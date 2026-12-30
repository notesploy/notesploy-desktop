import { ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  FIND_BAR_FOCUS_CHANNEL,
  FIND_BAR_REQUEST_CHANNEL,
  FIND_BAR_STATE_CHANNEL,
  type FindBarRequest,
  type FindBarState,
} from './find-bar';

// Preload of the find bar's own page only (see find-bar.ts). It drives the page's controls from
// the isolated world and exposes nothing to it. The main process checks the sender of every message.

function send(request: FindBarRequest): void {
  ipcRenderer.send(FIND_BAR_REQUEST_CHANNEL, request);
}

window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement;
  const field = document.getElementById('query') as HTMLInputElement;
  const counter = document.getElementById('counter') as HTMLElement;
  const next = document.getElementById('next') as HTMLButtonElement;
  const previous = document.getElementById('previous') as HTMLButtonElement;
  const searchAll = document.getElementById('search-all') as HTMLButtonElement;
  const close = document.getElementById('close') as HTMLButtonElement;

  const updateButtons = () => {
    const nothingToFind =
      field.value === '' || root.classList.contains('missing');
    next.disabled = nothingToFind;
    previous.disabled = nothingToFind;
  };
  updateButtons();

  field.addEventListener('input', () => {
    send({ type: 'query', text: field.value });
    updateButtons();
  });
  field.addEventListener('keydown', (event) => {
    // Enter also confirms a word in an input method editor; that one is not for the bar.
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (root.classList.contains('can-search-all')) send({ type: 'search' });
    else send({ type: event.shiftKey ? 'previous' : 'next' });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) send({ type: 'close' });
  });

  next.addEventListener('click', () => send({ type: 'next' }));
  previous.addEventListener('click', () => send({ type: 'previous' }));
  searchAll.addEventListener('click', () => send({ type: 'search' }));
  close.addEventListener('click', () => send({ type: 'close' }));
  for (const button of [next, previous]) {
    // A click keeps the text field focused, so the user can go on typing.
    button.addEventListener('mousedown', (event) => event.preventDefault());
  }

  ipcRenderer.on(
    FIND_BAR_STATE_CHANNEL,
    (_event: IpcRendererEvent, state: FindBarState) => {
      root.classList.toggle('dark', state.dark);
      root.classList.toggle('missing', state.missing);
      root.classList.toggle('elsewhere', state.elsewhere === true);
      root.classList.toggle('can-search-all', state.canSearchAll === true);
      counter.textContent = state.counter;
      updateButtons();
    },
  );
  ipcRenderer.on(
    FIND_BAR_FOCUS_CHANNEL,
    (_event: IpcRendererEvent, query: string) => {
      // Empty only in a new bar that replaces a crashed one; otherwise the text is still here.
      if (field.value === '') field.value = query;
      updateButtons();
      field.focus();
      field.select();
    },
  );

  send({ type: 'ready' });
});
