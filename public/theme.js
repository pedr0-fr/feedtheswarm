// Loaded in <head> without defer, so a saved light theme applies before the first paint.
const root = document.documentElement;
try { if (localStorage.getItem('theme') === 'light') root.dataset.theme = 'light'; } catch {}

document.addEventListener('DOMContentLoaded', () => {
  const toggle = document.getElementById('theme');
  const sync = () => toggle.setAttribute('aria-checked', String(root.dataset.theme !== 'light'));
  toggle.addEventListener('click', () => {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch {}
    sync();
  });
  sync();
  toggle.hidden = false;
});
