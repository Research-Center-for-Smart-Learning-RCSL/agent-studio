/** Where an agent can be run. The links are edited here when a new app build or address replaces an old one. */
export const runtimes = [
  { kind: "web", name: "agent.rcsl.online", href: "https://agent.rcsl.online" },
  { kind: "robot", name: "Robot", href: "https://drive.google.com/drive/folders/1e_Z1lfUA1RbBJIp3W76rLKRnIzrgPgFj?usp=sharing" },
  { kind: "tablet", name: "Tablet", href: "https://drive.google.com/drive/folders/1kN_NsrdOsK422Fc94Mub6qCW6QZG_4xm?usp=sharing" },
] as const;

export type RuntimeKind = (typeof runtimes)[number]["kind"];
