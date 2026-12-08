export const SETTINGS_SECTIONS = [
  { href: "/settings/integrations", label: "Integrations" },
  { href: "/settings/appearance", label: "Appearance" },
  { href: "/settings/tokens", label: "API tokens" },
  { href: "/settings/notifications", label: "Notifications" },
] as const;

export const SETTINGS_HOME = SETTINGS_SECTIONS[0].href;
