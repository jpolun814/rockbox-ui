/** Line icons, drawn here so that nothing has to be fetched. */

const PATHS = {
  play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none"/>',
  next: '<path d="M6 6v12l9-6z" fill="currentColor" stroke="none"/><path d="M17.5 6v12"/>',
  previous: '<path d="M18 6v12l-9-6z" fill="currentColor" stroke="none"/><path d="M6.5 6v12"/>',
  shuffle: '<path d="M3 7h3c5 0 7 10 12 10h3M3 17h3c1.700 0 3-1 4-2.500M14 9.500c1-1.500 2.300-2.500 4-2.500h3M18 4l3 3-3 3M18 14l3 3-3 3"/>',
  repeat: '<path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4"/>',
  repeatOne: '<path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4M11 10.500l1.500-1v5"/>',
  backup: '<path d="M4 15v4h16v-4M12 4v10M8 10l4 4 4-4"/>',
  smart: '<path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2M21 12h0"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5M12 8h.01"/>',
  columns: '<path d="M4 5h16v14H4zM9.5 5v14M14.5 5v14"/>',
  queue: '<path d="M4 6h16M4 11h16M4 16h8M17 14v7M13.500 17.500h7"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9zM16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9zM17 9.500l5 5M22 9.500l-5 5"/>',
  eject: '<path d="M12 5l7 8H5zM5 18h14"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  songs: '<path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  recent: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>',
  albums: '<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="2"/>',
  artists: '<circle cx="12" cy="8" r="3.500"/><path d="M5 20c.500-4 3.500-6 7-6s6.500 2 7 6"/>',
  genres: '<path d="M4 4h7l9 9-7 7-9-9zM8.500 8.500h.01"/>',
  years: '<path d="M5 6h14v14H5zM5 10h14M9 3.500v4M15 3.500v4"/>',
  covers: '<path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01"/>',
  duplicates: '<path d="M9 9h11v11H9zM5 15H4V4h11v1"/>',
  listening: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  themes: '<path d="M12 3.500a8.500 8.500 0 1 0 0 17c1.500 0 2-1 1.500-2.200-.600-1.500.300-2.800 2-2.800h2c2 0 3-1.200 3-3 0-5-4-9-8.500-9zM7.500 12h.01M10 8h.01M14.500 8h.01"/>',
  playlist: '<path d="M4 6h11M4 11h11M4 16h6"/><circle cx="16" cy="17" r="2.500"/><path d="M18.500 17V9l2.500 1"/>',
  card: '<path d="M7 3h8l4 4v14H5V5a2 2 0 0 1 2-2zM9 6v3M12 6v3M15 8v1"/>',
} as const;

export type IconName = keyof typeof PATHS;

export const icon = (name: IconName): string =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;

/** Fills in the icon of every element marked with data-icon, before any text it has. */
export function drawIcons(): void {
  for (const element of document.querySelectorAll<HTMLElement>('[data-icon]')) {
    element.insertAdjacentHTML('afterbegin', icon(element.dataset.icon as IconName));
  }
}

export function setIcon(element: HTMLElement, name: IconName): void {
  element.querySelector('.icon')?.remove();
  element.insertAdjacentHTML('afterbegin', icon(name));
}
