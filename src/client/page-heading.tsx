import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";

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

interface PublishedHeading {
  /** The route that published this heading. */
  pathname: string;
  heading: PageHeading | null;
}

export function PageHeadingProvider({ children }: { children: ReactNode }): ReactElement {
  const { pathname } = useLocation();
  const [published, setPublished] = useState<PublishedHeading>(() => ({
    pathname,
    heading: null,
  }));
  const publish = useCallback(
    (heading: PageHeading | null) => {
      setPublished({ pathname, heading });
    },
    [pathname],
  );
  // A heading belongs to the route that published it. Navigation hides the
  // previous route's heading in the same render, so the shell never shows a
  // stale title or needs its own path check.
  const heading = published.pathname === pathname ? published.heading : null;
  const value = useMemo<PageHeadingContextValue>(() => ({ heading, publish }), [heading, publish]);
  return <PageHeadingContext.Provider value={value}>{children}</PageHeadingContext.Provider>;
}

export function usePageHeadingValue(): PageHeading | null {
  return useContext(PageHeadingContext)?.heading ?? null;
}

/** Publish a route-owned heading; the provider drops it on unmount or navigation. */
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
