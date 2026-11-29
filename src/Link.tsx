import type { MouseEvent, ReactNode } from "react";

/** In-app link: History API navigation on a plain click, normal browser behaviour otherwise. */
export function Link({ to, navigate, className, children }: { to: string; navigate: (to: string) => void; className?: string; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // let the browser open new tabs
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  );
}
