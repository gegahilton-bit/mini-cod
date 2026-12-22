// Runs before anything is drawn, so that the app does not start in the wrong colours or layout.
(() => {
  const root = document.documentElement;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const small = matchMedia('(max-width: 56rem)');
  const medium = matchMedia('(max-width: 90rem)');

  const paint = () => {
    let theme = 'system';
    try {
      theme = JSON.parse(localStorage.getItem('second-look'))?.theme ?? theme;
    } catch {
      // No saved choice.
    }
    root.dataset.theme = theme === 'dark' || (theme !== 'light' && dark.matches) ? 'dark' : 'light';
  };

  // The list of chats is a drawer on small screens, and on medium ones while a page is open next to the chat.
  const arrange = () => root.classList.toggle('compact', small.matches || (medium.matches && root.classList.contains('has-panel')));

  paint();
  arrange();
  dark.addEventListener('change', paint);
  small.addEventListener('change', arrange);
  medium.addEventListener('change', arrange);
  addEventListener('themechange', paint);
  addEventListener('panelchange', arrange);
})();
