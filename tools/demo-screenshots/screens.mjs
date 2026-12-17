/**
 * JS (page side) true once the conversation list row named `name` carries no unread badge (a line
 * that is only a number): the PROOF that the app marked the open conversation read, which the shot
 * waits for instead of counting frames.
 */
export const rowRead = (name) => `(()=>{
  const hit=[...document.querySelectorAll('aside *, nav *, [role="listbox"] *')]
    .find((e)=>e.children.length===0 && (e.textContent||'').trim()===${JSON.stringify(name)});
  const row=hit?.closest('button,a,[role="option"],li,div[tabindex]');
  return !!row && !row.innerText.split('\\n').some((l)=>/^\\d+$/.test(l.trim()));
})()`;

/**
 * The screens the shooter opens, in one list: a path of the demo build and, when the screen is a
 * selection inside a page, the text of the row to click. `ready` is a CSS selector or a text the page
 * must show before the shot (the shot is taken when it is there, never after a fixed delay).
 */
export const SCREENS = [
  { name: 'feed', path: '/posts', ready: 'Soirée de rentrée' },
  { name: 'chats', path: '/chat', ready: 'Alex Exemple' },
  // `frames`: how many identical frames in a row prove the screen is done. `proof`: JS the page must
  // answer true first (an open conversation is marked read a moment AFTER it shows: the badge goes).
  { name: 'chat-open', path: '/chat', click: 'Alex Exemple', ready: 'Tu as vu le sujet du TP', proof: rowRead('Alex Exemple') },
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

/**
 * JS (page side) answering the centre `{x, y}` of the smallest element whose own text is `text`, or
 * null. The shooter clicks there with a REAL pointer ({@link realClick}): the app marks a conversation
 * read only for a person at a focused window, and a scripted `click()` is neither.
 */
export const centerOfText = (text) => `(()=>{
  const want=${JSON.stringify(text)};
  const hit=[...document.querySelectorAll('main *, [role="listbox"] *, aside *, nav *, button, a')]
    .filter((e)=>e.children.length===0 && (e.textContent||'').trim()===want)
    .at(0);
  if(!hit) return null;
  const r=hit.getBoundingClientRect();
  return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
})()`;

