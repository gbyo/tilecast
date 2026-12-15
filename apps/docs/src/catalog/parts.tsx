/** Pieces the plugin and Widget pages share. They render to plain HTML. */
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "cn";
import { buttonVariants } from "@tilecast/ui/button";

/** Where a person without Tilecast starts. */
export const getTilecast = "/getting-started/";

export function BackLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      data-pagefind-ignore=""
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        "-ms-2.5 w-fit text-muted-foreground",
      )}
    >
      <ArrowLeft aria-hidden="true" />
      {children}
    </a>
  );
}

export function LinkButton({
  href,
  variant,
  className,
  children,
}: {
  href: string;
  variant?: "default" | "outline";
  className?: string;
  children: ReactNode;
}) {
  return (
    <a href={href} className={cn(buttonVariants({ variant }), className)}>
      {children}
    </a>
  );
}

export function TextLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="font-medium text-foreground underline underline-offset-4 outline-none focus-visible:rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {children}
    </a>
  );
}

export function Steps({ children }: { children: ReactNode }) {
  return (
    <ol className="grid max-w-prose list-decimal gap-2 ps-5 text-sm/relaxed text-muted-foreground marker:text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">
      {children}
    </ol>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="max-w-prose text-sm/relaxed text-muted-foreground">
      {children}
    </p>
  );
}
