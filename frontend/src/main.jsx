import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import App from "./App.jsx";
import { PublicWebsite } from "./pages/Website.jsx";
import { CustomerPortal } from "./pages/CustomerPortal.jsx";
import "./style.css";
import './dark.css';
import "./workspace.css";
createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/website" element={<PublicWebsite />} />
        <Route path="/customer" element={<CustomerPortal />} />
        <Route path="/*" element={<App />} />
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
