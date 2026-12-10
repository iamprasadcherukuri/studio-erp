import express from "express";
import cors from "cors";
import helmet from "helmet";
import { ZodError } from "zod";
import { config } from "./config/env.js";
import { api } from "./controllers/api.js";
import { enhancements } from "./routes/enhancements.js";
import { masters } from "./routes/masters.js";
import { website } from "./routes/website.js";
import { quotations } from "./routes/quotations.js";
import { portal, portalManagement } from "./routes/customer-portal.js";
import { galleryManagement } from "./routes/galleries.js";
import { onlinePaymentManagement, paymentWebhooks } from "./routes/online-payments.js";
import { communicationsManagement } from "./routes/portal-communications.js";
import { startNotificationWorker } from "./services/portal-notifications.js";
import { serveLocalPhoto } from "./services/local-gallery-storage.js";
export const app = express();
app.set("trust proxy", config.proxyHops);
app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || config.origins.includes(origin))
        return callback(null, true);
      callback(
        Object.assign(new Error("Origin is not allowed"), { status: 403 }),
      );
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    exposedHeaders: ["Content-Disposition"],
    maxAge: 600,
  }),
);
app.use("/api/webhooks", paymentWebhooks);
app.use(express.json({ limit: "256kb" }));
app.get("/api/local-gallery-files", serveLocalPhoto);
app.get("/", (req, res) =>
  res.json({ status: "OK", service: "Studio Management API" }),
);
app.use("/api", website);
app.use("/api/quotations", quotations);
app.use("/api/customer-portal", portal);
app.use("/api/customer-portal-management", portalManagement);
app.use("/api/gallery-management", galleryManagement);
app.use("/api/online-payment-management", onlinePaymentManagement);
app.use("/api/portal-communications-management", communicationsManagement);
app.use("/api", enhancements);
app.use("/api", masters);
app.use("/api", api);
app.use((req, res) => res.status(404).json({ error: "Endpoint not found" }));
app.use((error, req, res, next) => {
  if (error instanceof ZodError)
    return res.status(400).json({
      error: error.issues
        .map((v) => `${v.path.join(".") || "Form"}: ${v.message}`)
        .join("; "),
    });
  if (error.code === "23503")
    return res.status(409).json({
      error:
        "This record is linked to another record. Check your selection or keep the existing record.",
    });
  if (error.code === "23505")
    return res.status(409).json({ error: "This record already exists." });
  if (error.code === "P0001")
    return res.status(409).json({ error: error.message });
  if (["23514", "22P02", "22007", "22008", "22003"].includes(error.code))
    return res
      .status(400)
      .json({ error: "Invalid field value. Check the form." });
  const status = error.status || 500;
  if (status >= 500) console.error(error.message);
  res.status(status).json({
    error:
      status >= 500
        ? "The server could not complete the request. Check the API and PostgreSQL connection."
        : error.message,
  });
});
if (process.env.NODE_ENV !== "test") {
  const host = process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1";
  app.listen(config.port, host, () => {
    console.log(`Studio API running on port ${config.port}`);
    startNotificationWorker();
  });
}
