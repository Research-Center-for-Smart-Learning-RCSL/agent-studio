import type { ReactNode } from "react";
import { Tag } from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, ExclamationCircleOutlined } from "@ant-design/icons";
import type { Light } from "@/lib/class-report";

// The word carries the status; the icon repeats it for sighted readers and is hidden from screen readers, which would read its name ("close-circle").
export const LIGHT_ICON: Record<Light, ReactNode> = {
  red: <CloseCircleOutlined aria-hidden />,
  yellow: <ExclamationCircleOutlined aria-hidden />,
  green: <CheckCircleOutlined aria-hidden />,
};
const COLOR: Record<Light, string> = { red: "error", yellow: "warning", green: "success" };
// antd's status text colours fall below 4.5:1 on their own backgrounds at tag size; these darker ones pass. Inline,
// because antd's generated rules outrank a module class.
const TEXT: Record<Light, string> = { red: "#a8071a", yellow: "#ad4e00", green: "#237804" };

/** A status as a tag: icon, colour and word together, never colour alone. `off` draws a status the thresholds leave empty. */
export function StatusTag({ light, off = false, children }: { light: Light; off?: boolean; children: ReactNode }) {
  return (
    <Tag icon={LIGHT_ICON[light]} color={off ? undefined : COLOR[light]} style={off ? undefined : { color: TEXT[light] }}>
      {children}
    </Tag>
  );
}
