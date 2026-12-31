import Link from "next/link";
import { ChipView } from "@/components/chip-view";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Products",
  description:
    "RW1, an inference chip for 8B-class models with a target of 17,000 tokens per second for one user, and RW0, the FPGA prototype that runs four open models in simulation.",
  path: "/products",
  image: "/products/opengraph-image.jpg",
});

const PRODUCTS = [
  {
    name: "rw1",
    title: "RW1",
    line: "Single-user inference for 8B-class models",
    status: "In design",
    label: "Concept render of the RW1 package with a nickel heat spreader",
    specs: [
      ["Reference model", "Llama 3.1 8B"],
      ["Throughput", "17,000 tokens/s, single user"],
      ["Token latency", "59 µs"],
      ["Context", "8,192 tokens"],
      ["Weights", "On chip, field-rewritable"],
      ["Architectures", "Dense and mixture-of-experts transformers"],
    ],
    basis: "Design targets. Concept render.",
  },
  {
    name: "rw0",
    title: "RW0",
    line: "The FPGA prototype of the architecture",
    status: "Running in simulation",
    label: "Concept render of the RW0 prototype board",
    specs: [
      ["Fastest run", "43,937 tokens/s, single stream"],
      ["Clock", "100 MHz"],
      ["Context", "512 tokens"],
      ["Models run", "4, bit-exact"],
      ["Architectures", "Dense and mixture-of-experts transformers"],
      ["Toolchain", "Compiles from ONNX"],
    ],
    basis: "Cycle-accurate simulation. Concept render.",
  },
] as const;

export default function Products() {
  return (
    <>
      <h1 className="unseen">Products</h1>
      {PRODUCTS.map((product) => (
        <section className={`product ${product.name}`} key={product.name}>
          <ChipView name={product.name} label={product.label} />
          <div className="title">
            <h2>{product.title}</h2>
            <p>{product.line}</p>
          </div>
          <p className="status">{product.status}</p>
          <dl>
            {product.specs.map(([term, value]) => (
              <div key={term}>
                <dt>{term}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="basis">{product.basis}</p>
        </section>
      ))}
      <section className="close">
        <h2>Your model, on our silicon</h2>
        <Link className="action" href="/contact?topic=early-access">
          Ask for early access
        </Link>
      </section>
    </>
  );
}
