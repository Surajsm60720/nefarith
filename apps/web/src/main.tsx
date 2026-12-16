import { createRoot } from "react-dom/client";
import App from "./App.tsx";
// Listens from the start: the Mac app can say the stage is covered before the stage itself loads.
import "./stageCover.ts";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(<App />);
