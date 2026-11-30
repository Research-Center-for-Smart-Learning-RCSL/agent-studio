"""Find what each model accepts for temperature, top_p, reasoning effort and verbosity, via the backend's settings check.

Run it inside the backend container so the runtime token never leaves it:

    ssh lab-100-18 "docker exec -i kebbi-browser-backend python - '<organization>' '<project>' gpt-6-luna gpt-6.1-terra" \
        < scripts/probe-model-limits.py > model-limits.json

The organization and project are names of a project that has a managed OpenAI key. Every probe is one real request of
a few tokens on that project. Progress goes to stderr and the result (JSON, one ModelLimits object per model, see
src/lib/model-limits.ts) to stdout; docs/design.md, Model limits, explains the result.

The GPT-6 models take any temperature or top_p only under some reasoning efforts, so each sampling setting is tested
under every accepted effort and with none set. A value accepted in every mode is "always" accepted (a default); the
efforts where more is accepted are the ones that free the setting, and the range is measured there.

Only a 400, 404 or 422 answer counts as "the model rejects this". Anything else (a limit, an outage, a bad token) is
retried and, if it persists, stops the run, so a bad night at the provider cannot be recorded as a model limit.
"""

import json
import os
import sys
import time
import urllib.request

ENDPOINT = "http://127.0.0.1:8003/api/studio/check-settings"
SETTINGS_STATUSES = {400, 404, 422}

GRIDS = {
    "temperature": [0, 0.1, 0.5, 1, 1.5, 2],
    "top_p": [0, 0.1, 0.5, 0.9, 0.98, 1],
}
EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
VERBOSITY = ["low", "medium", "high"]
PRECISION = 0.01


def say(text):
    print(text, file=sys.stderr, flush=True)


class Prober:
    def __init__(self, organization, project):
        self.organization = organization
        self.project = project
        self.token = os.environ.get("STUDIO_RUNTIME_TOKEN", "")
        if not self.token:
            raise SystemExit("STUDIO_RUNTIME_TOKEN is not set; run this inside the backend container.")
        self.calls = 0

    def accepts(self, settings):
        """True if OpenAI takes these settings, False if it rejects them as settings; anything else is retried."""
        body = json.dumps({"organization": self.organization, "project": self.project, "settings": settings}).encode()
        for attempt in range(4):
            self.calls += 1
            request = urllib.request.Request(
                ENDPOINT, data=body, method="POST",
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {self.token}"},
            )
            try:
                with urllib.request.urlopen(request, timeout=60) as response:
                    answer = json.loads(response.read())
            except Exception as exc:  # network error or a non-200 from the backend
                answer = {"ok": False, "transport": type(exc).__name__}
            if answer.get("ok") is True:
                return True
            if answer.get("status") in SETTINGS_STATUSES:
                return False
            say(f"  not a verdict ({json.dumps(answer)[:120]}); retrying")
            time.sleep(3 * (attempt + 1))
        raise SystemExit("The check keeps failing for a reason that is not about the settings; stopping.")

    def bisect(self, model, key, extra, good, bad):
        while abs(bad - good) > PRECISION + 1e-9:
            middle = round((good + bad) / 2, 4)
            if self.accepts({"model": model, key: middle, **extra}):
                good = middle
            else:
                bad = middle
        return good

    def sampling(self, model, modes):
        """temperature, top_p, sampling_efforts and always, from the accepted grid values in every mode."""
        accepted = {
            key: {
                mode: [v for v in grid if self.accepts({"model": model, key: v, **extra})]
                for mode, extra in modes.items()
            }
            for key, grid in GRIDS.items()
        }
        say(f"  accepted by mode: {json.dumps(accepted)}")
        always = {
            key: sorted(set.intersection(*[set(values) for values in per_mode.values()]))
            for key, per_mode in accepted.items()
        }
        free_modes = [
            mode for mode in modes
            if any(set(accepted[key][mode]) - set(always[key]) for key in GRIDS)
        ]
        result = {}
        for key, grid in GRIDS.items():
            beyond = [mode for mode in free_modes if set(accepted[key][mode]) - set(always[key])]
            if not beyond:
                result[key] = None
                continue
            values = sorted({v for mode in beyond for v in accepted[key][mode]})
            low, high = values[0], values[-1]
            extra = modes[beyond[0]]
            above = [v for v in grid if v > high]
            below = [v for v in grid if v < low]
            if above:
                high = self.bisect(model, key, extra, high, above[0])
            if below:
                low = self.bisect(model, key, extra, low, below[-1])
            inside = [v for v in grid if low <= v <= high and v not in values]
            if inside:
                say(f"  WARNING: {key} accepts {low}..{high} except {inside}; the range is an approximation")
            result[key] = {"min": low, "max": high}
        result["always"] = {key: values for key, values in always.items() if values}
        efforts = [mode for mode in free_modes if mode != "(unset)"]
        if efforts and len(free_modes) < len(modes):
            result["sampling_efforts"] = efforts
        return result

    def probe(self, model):
        say(model)
        if not self.accepts({"model": model}):
            return {"error": "the model itself is rejected with default settings"}
        efforts = [e for e in EFFORTS if self.accepts({"model": model, "reasoning": {"effort": e}})]
        say(f"  efforts: {efforts}")
        verbosity = [v for v in VERBOSITY if self.accepts({"model": model, "text": {"verbosity": v}})]
        say(f"  verbosity: {verbosity}")
        modes = {"(unset)": {}, **{e: {"reasoning": {"effort": e}} for e in efforts}}
        limits = self.sampling(model, modes)
        limits["reasoning_effort"] = efforts or None
        limits["verbosity"] = verbosity or None
        return limits


def main():
    if len(sys.argv) < 4:
        raise SystemExit("usage: python - <organization> <project> <model> [<model> ...]")
    prober = Prober(sys.argv[1], sys.argv[2])
    result = {model: prober.probe(model) for model in sys.argv[3:]}
    say(f"done after {prober.calls} requests")
    print(json.dumps({"probed_at": time.strftime("%Y-%m-%d"), "note": "each mode tested alone, other settings default", "models": result}, indent=2))


main()
