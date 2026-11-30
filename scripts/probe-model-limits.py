"""Find which sampling settings each model accepts, by asking the chat backend's settings check.

Run it inside the backend container so the runtime token never leaves it:

    ssh lab-100-18 "docker exec -i kebbi-browser-backend python - '<organization>' '<project>' gpt-6-luna gpt-6.1-terra" \
        < scripts/probe-model-limits.py > model-limits.json

The organization and project are names of a project that has a managed OpenAI key. Every probe is one real request of a
few tokens on that project. Progress goes to stderr, the result (JSON) to stdout; see docs/design.md, Model limits.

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

TEMPERATURE_GRID = [0, 0.1, 0.5, 1, 1.5, 2]
TOP_P_GRID = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.98, 1]
EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"]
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

    def range_of(self, model, key, grid):
        """The accepted interval of a numeric setting, or None when no grid value is accepted."""
        accepted = [v for v in grid if self.accepts({"model": model, key: v})]
        say(f"  {key}: accepted grid values {accepted}")
        if not accepted:
            return None
        low, high = min(accepted), max(accepted)
        above = [v for v in grid if v > high]
        below = [v for v in grid if v < low]
        if above:
            high = self.bisect(model, key, high, above[0])
        if below:
            low = self.bisect(model, key, low, below[-1])
        return {"min": low, "max": high}

    def bisect(self, model, key, good, bad):
        while abs(bad - good) > PRECISION + 1e-9:
            middle = round((good + bad) / 2, 4)
            if self.accepts({"model": model, key: middle}):
                good = middle
            else:
                bad = middle
        return good

    def values_of(self, model, build, candidates):
        accepted = [v for v in candidates if self.accepts({"model": model, **build(v)})]
        say(f"  accepted {accepted}")
        return accepted or None

    def probe(self, model):
        say(f"{model}")
        if not self.accepts({"model": model}):
            return {"error": "the model itself is rejected with default settings"}
        return {
            "temperature": self.range_of(model, "temperature", TEMPERATURE_GRID),
            "top_p": self.range_of(model, "top_p", TOP_P_GRID),
            "reasoning_effort": self.values_of(model, lambda v: {"reasoning": {"effort": v}}, EFFORTS),
            "verbosity": self.values_of(model, lambda v: {"text": {"verbosity": v}}, VERBOSITY),
        }


def main():
    if len(sys.argv) < 4:
        raise SystemExit("usage: python - <organization> <project> <model> [<model> ...]")
    prober = Prober(sys.argv[1], sys.argv[2])
    result = {model: prober.probe(model) for model in sys.argv[3:]}
    say(f"done after {prober.calls} requests")
    print(json.dumps({"probed_at": time.strftime("%Y-%m-%d"), "note": "each setting tested alone, other settings default", "models": result}, indent=2))


main()
