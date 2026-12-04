import { useState } from "react";
import { createRoot } from "react-dom/client";

import "../../index.css";
import { RefundPrototype, readRefundPrototypeVariant } from "./refund-prototype";

function StandalonePrototype() {
  const [variant, setVariant] = useState(
    () => readRefundPrototypeVariant(new URLSearchParams(location.search).get("variant")) ?? "A",
  );

  return (
    <RefundPrototype
      variant={variant}
      onVariantChange={(next) => {
        setVariant(next);

        if (
          location.protocol !== "file:" &&
          location.protocol !== "https:" &&
          location.protocol !== "http:"
        ) {
          return;
        }

        const url = new URL(location.href);
        url.searchParams.set("variant", next);

        try {
          history.replaceState(null, "", url);
        } catch {
          // Some embedded viewers restrict URL changes. Switching still works in memory.
        }
      }}
    />
  );
}

const root = document.getElementById("prototype");

if (root) {
  createRoot(root).render(<StandalonePrototype />);
}
