/** The pop-up menu, for right-clicks and "more" buttons. */

export type MenuItem =
  | { label: string; run: (() => void) | null; checked?: boolean }
  | { heading: string }
  | 'line';

const menu = () => document.getElementById('menu')!;
/** Where the keyboard was before the menu took it. */
let returnTo: HTMLElement | null = null;

export function hideMenu(): void {
  if (menu().hidden) return;
  const held = menu().contains(document.activeElement);
  menu().hidden = true;
  if (held) returnTo?.focus({ preventScroll: true });
}

export function showMenu(items: MenuItem[], x: number, y: number): void {
  if (!items.length) return;
  const element = menu();
  returnTo = document.activeElement as HTMLElement | null;
  element.replaceChildren(...items.map((item) => {
    if (item === 'line') return document.createElement('hr');
    if ('heading' in item) {
      const heading = document.createElement('small');
      heading.textContent = item.heading;
      return heading;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.checked !== undefined) {
      button.setAttribute('aria-checked', String(item.checked));
      button.classList.add('checkable');
    }
    button.textContent = item.label;
    button.disabled = !item.run;
    button.onclick = () => {
      hideMenu();
      item.run?.();
    };
    return button;
  }));
  element.hidden = false;
  element.scrollTop = 0;
  // Keep it inside the window.
  element.style.left = `${Math.max(4, Math.min(x, innerWidth - element.offsetWidth - 4))}px`;
  element.style.top = `${Math.max(4, Math.min(y, innerHeight - element.offsetHeight - 4))}px`;
  element.querySelector('button')?.focus();
}

/** Opens a menu hanging from a button. */
export function showMenuUnder(items: MenuItem[], button: HTMLElement): void {
  const box = button.getBoundingClientRect();
  showMenu(items, box.left, box.bottom + 4);
}

document.addEventListener('mousedown', (event) => {
  if (!menu().contains(event.target as Node)) hideMenu();
});
document.addEventListener('keydown', (event) => {
  if (menu().hidden) return;
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault();
    hideMenu();
    return;
  }
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const buttons = [...menu().querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(at + step + buttons.length) % buttons.length]?.focus();
}, true);
window.addEventListener('blur', hideMenu);
window.addEventListener('resize', hideMenu);
for (const id of ['scroller', 'grid']) document.getElementById(id)!.addEventListener('scroll', hideMenu);
