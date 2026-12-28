// Line icons for the canvas tools: 20 px, 1.6 stroke, round caps.

const PATHS: Record<string, string> = {
  pointer: 'M5 3.5l10 6.2-4.4 1.1 2.6 4.9-2 1-2.6-4.9-3.6 3z',
  hand: 'M7 10V5.2a1.2 1.2 0 0 1 2.4 0V9m0-4.6V4a1.2 1.2 0 0 1 2.4 0v5m0-4.2a1.2 1.2 0 0 1 2.4 0V10m0-3a1.2 1.2 0 0 1 2.4 0v4.5c0 3.3-2.4 5.5-5.4 5.5-2.2 0-3.6-1-4.6-2.6L4.4 12a1.2 1.2 0 0 1 2-1.3L7 11.6',
  lock: 'M5.5 9h9v7.5h-9zM7.5 9V6.5a2.5 2.5 0 0 1 5 0V9',
  unlock: 'M5.5 9h9v7.5h-9zM7.5 9V6.5a2.5 2.5 0 0 1 4.8-1',
  undo: 'M7.5 5.5L4 9l3.5 3.5M4 9h7.5a4 4 0 0 1 0 8H9',
  redo: 'M12.5 5.5L16 9l-3.5 3.5M16 9H8.5a4 4 0 0 0 0 8H11',
  minus: 'M5 10h10',
  plus: 'M10 5v10M5 10h10',
  fit: 'M4 7.5V4h3.5M16 7.5V4h-3.5M4 12.5V16h3.5M16 12.5V16h-3.5',
};

export function Icon({ name }: { name: keyof typeof PATHS | string }) {
  return (
    <svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}
