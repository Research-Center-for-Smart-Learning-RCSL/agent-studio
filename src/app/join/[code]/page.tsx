import type { Metadata } from "next";
import { auth, devLoginEnabled } from "@/auth";
import { lookupInvite } from "@/lib/class-join";
import { env } from "@/lib/env";
import { LanguageSelect } from "@/lib/i18n-client";
import { getTranslator } from "@/lib/i18n-server";
import { appAccessChoice } from "@/lib/app-access";
import { AppAccessControl } from "../../app-access-control";
import { bindAccount, signInToJoin, switchAccount } from "./actions";

// The address holds the student's personal code, so it must not travel in a Referer header or be indexed.
export const metadata: Metadata = { title: "RCSL Agent Studio", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function JoinPage(props: PageProps<"/join/[code]">) {
  const { code } = await props.params;
  const t = await getTranslator();
  const email = (await auth())?.user?.email?.toLowerCase();
  const invite = email ? await lookupInvite(email, code) : null;
  // Only someone with Studio access who is bound has a choice; a student alone is always limited to the class.
  const appAccess = email && invite?.state === "bound" ? await appAccessChoice(email) : null;

  const switchButton = (label: string) => (
    <form action={switchAccount.bind(null, code)}>
      <button className="studio-button" type="submit">{label}</button>
    </form>
  );

  return (
    <main className="studio-login">
      <section className="studio-panel login-card" aria-labelledby="join-title">
        <LanguageSelect />
        <h1 id="join-title">{t("加入班級")}</h1>
        {!email && (
          <>
            <p>{t("請用 Google 帳號登入，把這個帳號和老師給你的名單綁在一起。")}</p>
            <form action={signInToJoin.bind(null, code, undefined)}>
              <button className="studio-button login-primary" type="submit">{t("使用 Google 帳號登入")}</button>
            </form>
            {devLoginEnabled && (
              <form className="login-dev" action={signInToJoin.bind(null, code)}>
                <label htmlFor="dev-email">{t("開發帳號")}</label>
                <input id="dev-email" name="email" placeholder="dev@example.com" required />
                <button className="studio-button" type="submit">{t("開發登入")}</button>
              </form>
            )}
          </>
        )}
        {email && invite?.state === "ready" && (
          <>
            <p>{t("你要用 {0} 加入「{1}」，並成為名單上的 {2} 嗎？", [email, invite.className, invite.studentName])}</p>
            <p>{t("綁定之後無法自己更改，換帳號要請老師重置。請確認這是你要使用的帳號。")}</p>
            <form action={bindAccount.bind(null, code)}>
              <button className="studio-button login-primary" type="submit">{t("確認綁定")}</button>
            </form>
            {switchButton(t("換一個帳號"))}
          </>
        )}
        {email && invite?.state === "bound" && (
          <>
            <p role="status">{t("已完成，{0} 已綁定為「{1}」的 {2}。", [email, invite.className, invite.studentName])}</p>
            {appAccess && <AppAccessControl mode={appAccess.mode} />}
            <a className="studio-button login-primary" href={env.chatAppUrl}>{t("前往執行環境")}</a>
          </>
        )}
        {email && invite?.state === "taken" && (
          <>
            <p role="alert">{t("這個連結已經被另一個帳號綁定。如果那不是你，或是你要換帳號，請聯絡老師重置。")}</p>
            {switchButton(t("換一個帳號"))}
          </>
        )}
        {email && invite?.state === "duplicate" && (
          <>
            <p role="alert">{t("{0} 已經綁定為這個班的另一位學生。請聯絡老師，或換一個帳號。", [email])}</p>
            {switchButton(t("換一個帳號"))}
          </>
        )}
        {email && invite?.state === "invalid" && (
          <>
            <p role="alert">{t("這個連結已經失效，或是不正確。請向老師索取新的連結。")}</p>
            {switchButton(t("換一個帳號"))}
          </>
        )}
      </section>
    </main>
  );
}
