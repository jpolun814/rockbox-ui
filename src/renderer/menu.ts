/** The right-click menu. */

export type MenuItem = { label: string; run: (() => void) | null } | { heading: string } | 'line';

const menu = () => document.getElementById('menu')!;

export function hideMenu(): void {
  menu().hidden = true;
}

export function showMenu(items: MenuItem[], x: number, y: number): void {
  if (!items.length) return;
  const element = menu();
  element.replaceChildren(...items.map((item) => {
    if (item === 'line') return document.createElement('hr');
    if ('heading' in item) {
      const heading = document.createElement('small');
      heading.textContent = item.heading;
      return heading;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = item.label;
    button.disabled = !item.run;
    button.onclick = () => {
      hideMenu();
      item.run?.();
    };
    return button;
  }));
  element.hidden = false;
  // Keep it inside the window.
  element.style.left = `${Math.max(0, Math.min(x, innerWidth - element.offsetWidth - 4))}px`;
  element.style.top = `${Math.max(0, Math.min(y, innerHeight - element.offsetHeight - 4))}px`;
}

document.addEventListener('mousedown', (event) => {
  if (!menu().contains(event.target as Node)) hideMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') hideMenu();
});
window.addEventListener('blur', hideMenu);
window.addEventListener('resize', hideMenu);
for (const id of ['scroller', 'grid']) document.getElementById(id)!.addEventListener('scroll', hideMenu);
