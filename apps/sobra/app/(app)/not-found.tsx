import { Missing } from "@/components/missing";

/** Inside the app the shell already has the page's main. */
export default function NotFound() {
  return (
    <div className="grid min-h-[60dvh] content-center">
      <Missing />
    </div>
  );
}
