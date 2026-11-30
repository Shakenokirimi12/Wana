import { createClient } from "honox/client";

createClient({
  hydrate: async (elem, root) => {
    const { hydrateRoot } = await import("react-dom/client");
    hydrateRoot(root, elem as unknown as import("react").ReactNode);
  },
  createElement: async (type: unknown, props: unknown) => {
    const { createElement } = await import("react");
    return createElement(type as never, props as never) as unknown as Node;
  },
});

if (typeof document !== "undefined") {
  document.addEventListener("click", (ev) => {
    const target = ev.target as Node | null;
    for (const el of Array.from(
      document.querySelectorAll<HTMLDetailsElement>(
        "details[data-dismissible][open]"
      )
    )) {
      if (!target || !el.contains(target)) {
        el.open = false;
      }
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    for (const el of Array.from(
      document.querySelectorAll<HTMLDetailsElement>(
        "details[data-dismissible][open]"
      )
    )) {
      el.open = false;
    }
  });
}
