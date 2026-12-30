/** Where the sticky header ends, in pixels from the top of the window; its height varies. */
export const headerBottom = () => document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
