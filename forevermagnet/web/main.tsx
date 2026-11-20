import { createRoot } from "react-dom/client";
import App from "./app/page.tsx";
import "./app/globals.css";
import "./app/board.css";
import "./app/action-icons.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing Forever Magnet root element.");
createRoot(root).render(<App />);
