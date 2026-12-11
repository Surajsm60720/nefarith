import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { installLockWatch, pageLock } from "./lock.ts";
import "./styles.css";

// Any 423 the page meets tells the lock, whichever panel asked (lock.ts).
installLockWatch(pageLock());

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(<App />);
