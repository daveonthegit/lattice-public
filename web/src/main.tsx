import { ConvexReactClient } from "convex/react";
import { ConvexProvider } from "convex/react";
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import "./lattice.css";
import "./app.css";
import "./stack.css";
import "./theme.css";
import "./lists.css";
import "./project.css";

const url = import.meta.env.VITE_CONVEX_URL;
const root = createRoot(document.getElementById("root")!);

if (!url) {
  root.render(
    <main style={{ padding: 32 }}>
      <h1>Lattice is not configured</h1>
      <p className="note">Set VITE_CONVEX_URL to your Convex deployment URL and rebuild.</p>
    </main>,
  );
} else {
  const client = new ConvexReactClient(url);
  root.render(
    <React.StrictMode>
      <ConvexProvider client={client}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ConvexProvider>
    </React.StrictMode>,
  );
}
