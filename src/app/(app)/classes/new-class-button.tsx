"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { App, Button, Form, Input, Modal } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { createClassAction } from "./actions";

// Mounted only while it is open, so every opening starts from an empty form.
function NewClassModal({ onClose }: { onClose: () => void }) {
  const { t, error } = useI18n();
  const { message } = App.useApp();
  const router = useRouter();
  const [form] = Form.useForm<{ name: string }>();
  const [busy, setBusy] = useState(false);

  const submit = async ({ name }: { name: string }) => {
    // Enter in the field submits the form again even while the button is loading.
    if (busy) return;
    setBusy(true);
    const result = await createClassAction(name);
    if (!result.ok) {
      // After a refusal the dialog stays with what was typed.
      message.error(error(result.error));
      setBusy(false);
      return;
    }
    message.success(t("已建立班級"));
    // Stay busy until the page changes: a second submit now would make a second class.
    router.push(`/classes/${result.data!.id}`);
  };

  return (
    <Modal open title={t("新增班級")} okText={t("建立")} cancelText={t("取消")} confirmLoading={busy} onOk={() => form.submit()} onCancel={onClose} destroyOnHidden>
      <Form form={form} layout="vertical" onFinish={submit}>
        <Form.Item name="name" label={t("班級名稱")} rules={[{ required: true, whitespace: true, message: t("請輸入班級名稱") }, { max: 80, message: t("班級名稱最多 80 個字") }]}>
          <Input autoFocus placeholder={t("例如：通識英文 A 班")} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export function NewClassButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // Pages outside the admin panel have no antd App around them, and without one useApp().message is empty.
  return (
    <App component={false}>
      <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>{t("新增班級")}</Button>
      {open && <NewClassModal onClose={() => setOpen(false)} />}
    </App>
  );
}
