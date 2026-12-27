import Link from "next/link";

export default function NotFound() {
  return (
    <main className="missing">
      <h1>This page is not here</h1>
      <p>If it is a project, ask its owner for a new link.</p>
      <Link className="button" href="/dashboard">
        Your projects
      </Link>
    </main>
  );
}
