/**
 * The screens the shooter opens, in one list: a path of the demo build and, when the screen is a
 * selection inside a page, the text of the row to click. `ready` is a CSS selector or a text the page
 * must show before the shot (the shot is taken when it is there, never after a fixed delay).
 */
export const SCREENS = [
  { name: 'feed', path: '/posts', ready: 'Soirée de rentrée' },
  { name: 'chats', path: '/chat', ready: 'Alex Exemple' },
  // `frames`: how many identical frames in a row prove the screen is done. An open conversation is
  // marked read a moment AFTER it shows (the tile's unread badge goes), so it must hold still longer.
  { name: 'chat-open', path: '/chat', click: 'Alex Exemple', ready: 'Tu as vu le sujet du TP', frames: 12 },
  { name: 'community', path: '/communities', ready: 'entraide-cours', frames: 8 },
  { name: 'agenda', path: '/calendar', ready: 'Agenda des associations' },
  { name: 'association', path: '/associations/bde-fictif', ready: 'Bureau des Élèves Fictif' },
  { name: 'forms', path: '/forms', ready: 'Sortie du Club Photo Exemple' },
  { name: 'mail', path: '/mail', ready: 'boîte mail' },
  { name: 'settings', path: '/settings', ready: 'Préférences' },
  { name: 'games', path: '/games', ready: 'Camille Fictif' },
];

/** JS (page side) true when `needle` is visible text on the page. */
export const textShown = (needle) =>
  `(document.body.innerText||'').includes(${JSON.stringify(needle)})`;

/** JS (page side) clicking the smallest element whose own text is `text`; true if one was found. */
export const clickText = (text) => `(()=>{
  const want=${JSON.stringify(text)};
  const hit=[...document.querySelectorAll('main *, [role="listbox"] *, aside *, nav *, button, a')]
    .filter((e)=>e.children.length===0 && (e.textContent||'').trim()===want)
    .at(0);
  const target=hit?.closest('button,a,[role="button"],[role="option"],li,div[tabindex]')??hit;
  if(!target) return false;
  target.click();
  return true;
})()`;
