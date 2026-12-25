import Link from "next/link";

export default function Page() {
  return (
    <main className="flex min-h-dvh items-baseline gap-4 p-8">
      <h1 className="font-calistoga text-5xl text-muted-foreground">403</h1>
      <p>
        Not allowed.{" "}
        <Link className="underline" href="/admin/dashboard">
          Dashboard
        </Link>
      </p>
    </main>
  );
}
