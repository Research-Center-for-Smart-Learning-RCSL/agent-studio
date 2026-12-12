/** Where an agent can be run. The links are edited here when a new app build or address replaces an old one. */
export const runtimes = [
  { kind: "web", name: "agent.rcsl.online", href: "https://agent.rcsl.online" },
  { kind: "robot", name: "Robot", href: "https://drive.google.com/drive/folders/1ih9c7cf7I8Cq4jVSrd01OXtcfkttfN6G?usp=sharing" },
  { kind: "tablet", name: "Tablet", href: "https://drive.google.com/drive/folders/1IZ40uZJk185tPl84A6N7A0xkO6F3ZNeB?usp=sharing" },
] as const;

export type RuntimeKind = (typeof runtimes)[number]["kind"];
