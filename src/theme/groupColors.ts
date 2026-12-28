/**
 * Penpal group color themes. Names must match PENPAL_GROUP_COLORS in worker/src/penpalGroups.ts.
 */
export const PENPAL_GROUP_COLOR_NAMES = ['blue', 'orange', 'green', 'purple', 'red', 'teal', 'pink', 'yellow'] as const;
export type PenpalGroupColorName = (typeof PENPAL_GROUP_COLOR_NAMES)[number];

export interface GroupColorStyle {
  solid: string;
  bg: string;
  border: string;
  text: string;
}

const LIGHT: Record<PenpalGroupColorName, GroupColorStyle> = {
  blue: { solid: '#2563eb', bg: '#eff6ff', border: '#93c5fd', text: '#1e40af' },
  orange: { solid: '#ea580c', bg: '#fff7ed', border: '#fdba74', text: '#9a3412' },
  green: { solid: '#16a34a', bg: '#f0fdf4', border: '#86efac', text: '#166534' },
  purple: { solid: '#7c3aed', bg: '#f5f3ff', border: '#c4b5fd', text: '#5b21b6' },
  red: { solid: '#dc2626', bg: '#fef2f2', border: '#fca5a5', text: '#991b1b' },
  teal: { solid: '#0d9488', bg: '#f0fdfa', border: '#5eead4', text: '#115e59' },
  pink: { solid: '#db2777', bg: '#fdf2f8', border: '#f9a8d4', text: '#9d174d' },
  yellow: { solid: '#ca8a04', bg: '#fefce8', border: '#fde047', text: '#854d0e' },
};

const DARK: Record<PenpalGroupColorName, GroupColorStyle> = {
  blue: { solid: '#3b82f6', bg: '#0f1b33', border: '#1d4ed8', text: '#93c5fd' },
  orange: { solid: '#f97316', bg: '#2a1608', border: '#c2410c', text: '#fdba74' },
  green: { solid: '#22c55e', bg: '#0c2214', border: '#15803d', text: '#86efac' },
  purple: { solid: '#8b5cf6', bg: '#1d1533', border: '#6d28d9', text: '#c4b5fd' },
  red: { solid: '#ef4444', bg: '#2a0f0f', border: '#b91c1c', text: '#fca5a5' },
  teal: { solid: '#14b8a6', bg: '#0a2321', border: '#0f766e', text: '#5eead4' },
  pink: { solid: '#ec4899', bg: '#2a0f1e', border: '#be185d', text: '#f9a8d4' },
  yellow: { solid: '#eab308', bg: '#2a2208', border: '#a16207', text: '#fde047' },
};

export function getGroupColorStyle(color: string | null | undefined, isDark: boolean): GroupColorStyle {
  const palette = isDark ? DARK : LIGHT;
  return palette[(color as PenpalGroupColorName) in palette ? (color as PenpalGroupColorName) : 'blue'];
}
