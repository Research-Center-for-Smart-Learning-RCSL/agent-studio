"use client";

import { useState } from "react";
import { App, Form, Input, Modal, Segmented, Select, Typography } from "antd";
import { useI18n } from "@/lib/i18n-client";
import { compareNames } from "@/lib/project-key-view";
import { addProjectKeyAction } from "../../actions";
import type { Act } from "./project-keys-tab";

type Props = {
  isAdmin: boolean;
  organizations: { id: string; name: string; active: boolean }[];
  projects: { id: string; name: string; organizationId: string; active: boolean }[];
  /** The project to start on, when the dialog is opened from a project's own row. */
  initialProjectId?: string;
  act: Act;
  onClose: () => void;
  onAdded: () => void;
};

type FormValues = { projectId?: string; organizationId?: string; projectName?: string; key?: string };

// Mounted only while it is open, so every opening starts from an empty form.
export function AddKeyModal({ isAdmin, organizations, projects, initialProjectId, act, onClose, onAdded }: Props) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [busy, setBusy] = useState(false);

  const organizationName = new Map(organizations.map((o) => [o.id, o.name]));
  const projectOptions = projects
    .filter((p) => p.active)
    .map((p) => ({ value: p.id, label: `${organizationName.get(p.organizationId) ?? ""} / ${p.name}` }))
    .sort((a, b) => compareNames(a.label, b.label));
  const dropdown = { popupMatchSelectWidth: true, classNames: { popup: { root: "admin-scope-dropdown" } } } as const;

  const add = async (values: FormValues) => {
    setBusy(true);
    try {
      const r = await act(
        addProjectKeyAction(mode === "existing" ? { key: values.key, projectId: values.projectId } : { key: values.key, organizationId: values.organizationId, projectName: values.projectName }),
      );
      // After a refusal the dialog stays with what was typed, so the project can be corrected and the key sent again.
      if (r.ok && r.data) {
        if (r.data.status === "exists") message.info(t("這把金鑰已經存在"));
        else if (r.data.projectCreated) message.success(t("已建立專案「{0}」並加入金鑰（…{1}）", [r.data.projectName, r.data.lastFour]));
        else message.success(t("已加入金鑰（…{0}）", [r.data.lastFour]));
        onAdded();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={t("新增金鑰")}
      width={520}
      mask={{ closable: false }}
      // While a key is being sent the dialog cannot be dismissed, so a late answer never lands on a form the user has left.
      closable={!busy}
      keyboard={!busy}
      okText={t("新增")}
      cancelText={t("取消")}
      okButtonProps={{ loading: busy }}
      cancelButtonProps={{ disabled: busy }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      {isAdmin && (
        <Segmented<"existing" | "new">
          style={{ marginBottom: 12 }}
          value={mode}
          onChange={(value) => {
            setMode(value);
            form.resetFields(["projectId", "organizationId", "projectName"]);
          }}
          options={[
            { value: "existing", label: t("現有專案") },
            { value: "new", label: t("建立新專案") },
          ]}
        />
      )}
      <Form form={form} layout="vertical" requiredMark={false} initialValues={{ projectId: initialProjectId }} onFinish={add}>
        {mode === "existing" ? (
          <Form.Item name="projectId" label={t("專案")} rules={[{ required: true, message: t("請選擇專案") }]}>
            <Select aria-label={t("選擇專案")} placeholder={t("選擇專案")} showSearch={{ optionFilterProp: "label" }} {...dropdown} options={projectOptions} />
          </Form.Item>
        ) : (
          <>
            <Form.Item name="organizationId" label={t("加入到組織")} rules={[{ required: true, message: t("請選擇組織") }]}>
              <Select
                aria-label={t("加入到組織")}
                placeholder={t("加入到組織")}
                showSearch={{ optionFilterProp: "label" }}
                {...dropdown}
                options={organizations.filter((o) => o.active).map((o) => ({ value: o.id, label: o.name }))}
              />
            </Form.Item>
            <Form.Item
              name="projectName"
              label={t("新專案名稱")}
              extra={t("專案 ID 由金鑰向 OpenAI 查得。專案名稱要與登錄表使用的名稱相同，agent.rcsl.online 與 Logs 才找得到它。")}
              rules={[{ required: true, message: t("必填") }]}
            >
              <Input aria-label={t("新專案名稱")} maxLength={150} />
            </Form.Item>
          </>
        )}
        <Form.Item
          name="key"
          label={t("專案金鑰")}
          extra={<Typography.Text type="secondary">{t("金鑰只寫不讀：送出後不會再顯示，只留末四碼與指紋。")}</Typography.Text>}
          rules={[{ required: true, message: t("必填") }]}
          style={{ marginBottom: 0 }}
        >
          <Input.Password
            aria-label={t("專案金鑰")}
            placeholder="sk-proj-… / sk-svcacct-…"
            autoComplete="new-password"
            spellCheck={false}
            visibilityToggle={false}
            maxLength={300}
            onPressEnter={() => form.submit()}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
