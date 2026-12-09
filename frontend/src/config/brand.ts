/**
 * Branding. Change name, tagline and colors here (or via VITE_APP_NAME) to
 * rebrand the app. The logo is the <Logo/> component (components/Logo.tsx),
 * which reads the colors below. iOS display name lives in ios/project.yml.
 */
export const brand = {
  name: import.meta.env.VITE_APP_NAME || 'DirectLink',
  tagline: 'Transferência direta entre dispositivos',
  colors: {
    accent: '#2F6BFF',
    accentAlt: '#00B8F0',
  },
  repoUrl: 'https://github.com/',
} as const;
