import { Footer, Header } from "@/components/shell";

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-5 sm:px-8">
        <Header />
        <main id="main" className="flex-1 pb-16">
          {children}
        </main>
        <Footer />
      </div>
    </>
  );
}
