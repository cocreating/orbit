import './ui/styles.css';

const THEME_KEY = 'orbit:theme';

function getStoredTheme(): 'day' | 'night' {
  try {
    return window.localStorage.getItem(THEME_KEY) === 'night' ? 'night' : 'day';
  } catch {
    return 'day';
  }
}

function applyTheme(theme: 'day' | 'night'): void {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.getElementById('meta-theme-color');
  meta?.setAttribute('content', theme === 'day' ? '#e8e3da' : '#111110');
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Ignore storage restrictions
  }
}

let theme = getStoredTheme();
applyTheme(theme);

const toggleTheme = (): void => {
  theme = theme === 'day' ? 'night' : 'day';
  applyTheme(theme);
};

document.getElementById('btn-about-theme')?.addEventListener('click', toggleTheme);

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === 't') {
    toggleTheme();
  }
});
