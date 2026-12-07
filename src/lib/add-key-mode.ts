/** Where an added key goes: a project Studio holds, a new project in an organization Studio holds, or a new organization with its first project. */
export type AddKeyMode = "existing" | "new" | "organization";

/** The dialog says what filing the key also creates, so the button that opens it can keep a short name. */
export const addKeyTitle = (mode: AddKeyMode, t: (text: string) => string) => (mode === "organization" ? t("新增金鑰並建立組織") : mode === "new" ? t("新增金鑰並建立專案") : t("新增金鑰"));
