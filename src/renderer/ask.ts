/** Small in-window questions. Electron has no built-in text prompt. */

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Shows the question and resolves with the chosen button's position, or null if dismissed. */
function show(text: string, buttons: string[], accept: (choice: number) => boolean): Promise<number | null> {
  const dialog = byId<HTMLDialogElement>('ask');
  byId('ask-text').textContent = text;
  byId('ask-problem').textContent = '';
  return new Promise((resolve) => {
    const finish = (choice: number | null) => {
      dialog.onclose = null;
      dialog.close();
      resolve(choice);
    };
    byId('ask-buttons').replaceChildren(...buttons.map((label, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = () => accept(index) && finish(index);
      return button;
    }));
    // Enter in the text box picks the first button.
    byId('ask-input').onkeydown = (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (accept(0)) finish(0);
    };
    dialog.onclose = () => resolve(null);
    dialog.showModal();
  });
}

export function choose(text: string, buttons: string[]): Promise<number | null> {
  byId('ask-input').hidden = true;
  return show(text, buttons, () => true);
}

/** Asks for a line of text, refusing it for as long as `problem` finds fault. */
export async function askName(
  text: string,
  initial: string,
  action: string,
  problem: (value: string) => string | null,
): Promise<string | null> {
  const input = byId<HTMLInputElement>('ask-input');
  input.hidden = false;
  input.value = initial;
  const answer = show(text, [action, 'Cancel'], (choice) => {
    const fault = choice === 0 ? problem(input.value.trim()) : null;
    byId('ask-problem').textContent = fault ?? '';
    return !fault;
  });
  input.select();
  return (await answer) === 0 ? input.value.trim() : null;
}
