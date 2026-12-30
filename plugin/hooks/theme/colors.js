// Claude 主题的明暗两套配色，来自 BackdropKit（https://github.com/winchxyz/backdropkit，MIT）。
// 浅色时段用 COLORS，深色时段用 NIGHT_COLORS。make-colors.js 是 Claude Code 自带的配色工具，原样复制。
const ROLES = { accent: '#1b8ef8', danger: '#d2412f', success: '#4b8a24', warning: '#e89400', pro: '#7a52d1' }

export const COLORS = {
  label: 'Pigeon',
  only: 'light',
  roles: ROLES,
  light: {
    gray: {
      anchors: {
        'surface-0': '#dbeaf8',
        'surface-1': '#e7f2fc',
        'surface-2': '#f3f9fe',
        'text-primary': '#0c2140',
        'text-secondary': '#1d3656',
        'text-muted': '#2f4566',
      },
    },
  },
}

export const NIGHT_COLORS = {
  label: 'Pigeon night',
  only: 'dark',
  roles: ROLES,
  dark: {
    gray: {
      anchors: {
        'surface-0': '#111834',
        'surface-1': '#151d3c',
        'surface-2': '#1a2245',
        'surface-3': '#1d264b',
        'text-primary': '#eef1fb',
        'text-secondary': '#d3d8ec',
        'text-muted': '#b5bcd8',
      },
    },
  },
}

// How far the desktop blurs the scene behind its panels.
export const BLUR = 28
