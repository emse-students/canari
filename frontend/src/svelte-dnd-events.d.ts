import type { DndEvent } from 'svelte-dnd-action';

/**
 * The two events `svelte-dnd-action` dispatches on a zone. The library types them through the
 * `ActionReturn` of `dndzone`, which the compiler only reads for the `use:` directive; an
 * attachment built with `fromAction` carries no element attributes, so they are declared here.
 * `any` because one declaration serves every zone, each with its own item type.
 */
declare module 'svelte/elements' {
  interface HTMLAttributes<T> {
    onconsider?: (event: CustomEvent<DndEvent<any>> & { currentTarget: EventTarget & T }) => void;
    onfinalize?: (event: CustomEvent<DndEvent<any>> & { currentTarget: EventTarget & T }) => void;
  }
}
