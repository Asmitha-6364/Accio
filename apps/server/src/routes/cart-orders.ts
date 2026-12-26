import {
  addCartItemForUser,
  cancelOrderForUser,
  CartItemInputSchema,
  clearCartForUser,
  getCartForUser,
  getOrderForUser,
  listOrdersForUser,
  placeOrder,
  PlaceOrderInputSchema,
  previewOrder,
  removeCartItemForUser,
  updateCartItemForUser,
  UpdateCartItemQuantitySchema,
  type DbClient,
} from "@twiggy/core";
import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import {
  createRequireAuth,
  getAuth,
  type AuthenticatedRequest,
} from "../middleware/auth.js";

const CancelBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export interface CartOrdersRouterOptions {
  readonly db: DbClient;
  readonly confirmationTtlSeconds?: number | undefined;
  readonly simStepSeconds?: number | undefined;
  readonly ssePollMs?: number | undefined;
  readonly sseMaxDurationMs?: number | undefined;
  readonly now?: () => Date;
}

export function createCartOrdersRouter(options: CartOrdersRouterOptions): Router {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const ssePollMs = options.ssePollMs ?? 2000;
  const sseMaxDurationMs = options.sseMaxDurationMs ?? 55_000;
  const commerceOpts = {
    ...(options.confirmationTtlSeconds !== undefined
      ? { confirmationTtlSeconds: options.confirmationTtlSeconds }
      : {}),
    ...(options.simStepSeconds !== undefined
      ? { simStepSeconds: options.simStepSeconds }
      : {}),
    now,
  };

  const router = Router();
  const requireAuth = createRequireAuth(db, now);

  router.get(
    "/cart",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const cart = await getCartForUser(db, getAuth(req).user.id);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cart/items",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const input = CartItemInputSchema.parse(req.body);
        const cart = await addCartItemForUser(db, getAuth(req).user.id, input);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    "/cart/items/:dishId",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const dishId = req.params.dishId;
        if (!dishId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing dishId" } });
          return;
        }
        const input = UpdateCartItemQuantitySchema.parse(req.body);
        const cart = await updateCartItemForUser(db, getAuth(req).user.id, dishId, input);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/cart/items/:dishId",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const dishId = req.params.dishId;
        if (!dishId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing dishId" } });
          return;
        }
        const cart = await removeCartItemForUser(db, getAuth(req).user.id, dishId);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/cart",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const cart = await clearCartForUser(db, getAuth(req).user.id);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/orders/preview",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const preview = await previewOrder(db, getAuth(req).user.id, commerceOpts);
        res.status(200).json({ preview });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/orders",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const input = PlaceOrderInputSchema.parse(req.body ?? {});
        const order = await placeOrder(db, getAuth(req).user.id, input, commerceOpts);
        res.status(201).json({ order });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/orders",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orders = await listOrdersForUser(db, getAuth(req).user.id, now());
        res.status(200).json({ orders });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/orders/:id",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orderId = req.params.id;
        if (!orderId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing order id" } });
          return;
        }
        const order = await getOrderForUser(db, getAuth(req).user.id, orderId, now());
        res.status(200).json({ order });
      } catch (err) {
        next(err);
      }
    },
  );

  // Live order-status SSE stream (Vercel serverless safe: capped <= 55s, client reconnects).
  router.get(
    "/orders/:id/stream",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const auth = getAuth(req);
      const orderId = req.params.id;
      if (!orderId) {
        res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing order id" } });
        return;
      }

      // Verify ownership before starting SSE stream.
      let initial;
      try {
        initial = await getOrderForUser(db, auth.user.id, orderId, now());
      } catch (err) {
        next(err);
        return;
      }

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const emit = (event: string, data: unknown) => {
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      emit("status", initial);

      if (initial.status === "DELIVERED" || initial.status === "CANCELLED") {
        emit("done", { status: initial.status });
        res.end();
        return;
      }

      let closed = false;
      let lastStatus: string = initial.status;
      const startedAt = Date.now();

      const cleanup = () => {
        if (!closed) {
          closed = true;
          clearInterval(timer);
          res.end();
        }
      };

      req.on("close", cleanup);

      const timer = setInterval(async () => {
        if (closed) return;
        try {
          const updated = await getOrderForUser(db, auth.user.id, orderId, now());
          if (updated.status !== lastStatus) {
            lastStatus = updated.status;
            emit("status", updated);
          } else {
            res.write(": keepalive\n\n");
          }

          if (
            updated.status === "DELIVERED" ||
            updated.status === "CANCELLED" ||
            Date.now() - startedAt >= sseMaxDurationMs
          ) {
            emit("done", { status: updated.status });
            cleanup();
          }
        } catch {
          cleanup();
        }
      }, ssePollMs);
    },
  );

  router.post(
    "/orders/:id/cancel",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orderId = req.params.id;
        if (!orderId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing order id" } });
          return;
        }
        const body = CancelBodySchema.parse(req.body ?? {});
        const order = await cancelOrderForUser(
          db,
          getAuth(req).user.id,
          orderId,
          body.reason,
          now(),
        );
        res.status(200).json({ order });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
