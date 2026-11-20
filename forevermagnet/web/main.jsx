import { createRoot } from "react-dom/client";
import App from "./app/page.jsx";
import "./app/globals.css";
import "./app/board.css";

createRoot(document.getElementById("root")).render(<App />);
