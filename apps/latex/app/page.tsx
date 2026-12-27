import { Landing } from "@/components/landing/landing";
import { currentSubject, signInUrl } from "@/lib/viewer";
import "./landing.css";

export default async function Page() {
  const signedIn = (await currentSubject()) !== null;
  return (
    <Landing
      signedIn={signedIn}
      // Sign-in happens on the way to the page that needs it.
      signInBase={signInUrl("/dashboard")}
    />
  );
}
