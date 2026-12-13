import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

/**
 * A route-owned title and subtitle for the shell's breadcrumb.
 *
 * The top bar renders outside the routed outlet, so a view that knows more
 * than the path does (the Smart Collection editor) publishes its heading here
 * instead of duplicating that state in the shell.
 */
export interface PageHeading {
  title: string;
  subtitle: string;
}

interface PageHeadingContextValue {
  heading: PageHeading | null;
  publish(heading: PageHeading | null): void;
}

const PageHeadingContext = createContext<PageHeadingContextValue | null>(null);

export function PageHeadingProvider({ children }: { children: ReactNode }): ReactElement {
  const [heading, setHeading] = useState<PageHeading | null>(null);
  const value = useMemo<PageHeadingContextValue>(
    () => ({ heading, publish: setHeading }),
    [heading],
  );
  return <PageHeadingContext.Provider value={value}>{children}</PageHeadingContext.Provider>;
}

export function usePageHeadingValue(): PageHeading | null {
  return useContext(PageHeadingContext)?.heading ?? null;
}

/** Publish a route-owned heading; the shell clears it when the route unmounts. */
export function usePageHeading({ title, subtitle }: PageHeading): void {
  const publish = useContext(PageHeadingContext)?.publish ?? null;
  useEffect(() => {
    if (publish === null) {
      return;
    }
    publish({ title, subtitle });
    return () => publish(null);
  }, [publish, title, subtitle]);
}
