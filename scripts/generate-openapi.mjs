import fs from "node:fs";
import path from "node:path";
import { Project, SyntaxKind } from "ts-morph";

const project = new Project({
  tsConfigFilePath: path.resolve("tsconfig.json"),
  skipAddingFilesFromTsConfig: true,
});

const source = project.addSourceFileAtPath(path.resolve("src/server.ts"));

const METHODS = new Set(["get", "post", "put", "patch", "delete"]);

const exampleFor = (schema, key = "") => {
  if (schema.example !== undefined) return schema.example;

  if (schema.enum?.length) return schema.enum[0];

  if (schema.type === "object") {
    return Object.fromEntries(
      Object.entries(schema.properties || {}).map(([k, v]) => [
        k,
        exampleFor(v, k),
      ]),
    );
  }

  if (schema.type === "array") {
    return [exampleFor(schema.items || {})];
  }

  if (schema.type === "integer" || schema.type === "number") {
    return 1;
  }

  if (schema.type === "boolean") return true;

  if (key.includes("phone")) return "+254712345678";
  if (key.includes("email")) return "user@example.com";
  if (key.includes("password")) return "Password123!";
  if (key.includes("pin")) return "123456";
  if (key.includes("token")) return "example_token";
  if (key.includes("address")) return "TMockWalletAddress123";
  if (key.includes("date") || key.endsWith("_at")) {
    return "2026-12-08T12:00:00.000Z";
  }

  return "string";
};

function resolveExpression(expression, depth = 0) {
  if (!expression || depth > 5) return undefined;

  if (expression.getKind() === SyntaxKind.ParenthesizedExpression) {
    return resolveExpression(expression.getExpression(), depth + 1);
  }

  if (expression.getKind() === SyntaxKind.AsExpression) {
    return resolveExpression(expression.getExpression(), depth + 1);
  }

  if (expression.getKind() === SyntaxKind.ObjectLiteralExpression) {
    return expression;
  }

  if (expression.getKind() === SyntaxKind.Identifier) {
    const declarations = expression.getSymbol()?.getDeclarations() || [];

    for (const declaration of declarations) {
      if (declaration.getKind() === SyntaxKind.VariableDeclaration) {
        return resolveExpression(declaration.getInitializer(), depth + 1);
      }

      if (declaration.getKind() === SyntaxKind.FunctionDeclaration) {
        const returned = declaration
          .getDescendantsOfKind(SyntaxKind.ReturnStatement)
          .map((statement) => statement.getExpression())
          .filter(Boolean);

        if (returned.length) {
          return resolveExpression(returned[0], depth + 1);
        }
      }
    }
  }

  if (expression.getKind() === SyntaxKind.CallExpression) {
    const name = expression.getExpression().getText();
    const declarations =
      expression.getExpression().getSymbol()?.getDeclarations() || [];

    for (const declaration of declarations) {
      if (declaration.getKind() === SyntaxKind.FunctionDeclaration) {
        const returned = declaration
          .getDescendantsOfKind(SyntaxKind.ReturnStatement)
          .map((statement) => statement.getExpression())
          .filter(Boolean);

        if (returned.length) {
          return resolveExpression(returned[0], depth + 1);
        }
      }
    }

    // Handles simple helper calls such as publicUser(user).
    return undefined;
  }

  return undefined;
}

function inferSchema(expression, depth = 0) {
  if (!expression || depth > 5) {
    return { type: "object", description: "Could not fully infer this value." };
  }

  const kind = expression.getKind();

  if (kind === SyntaxKind.StringLiteral) {
    return { type: "string", example: expression.getLiteralValue() };
  }

  if (kind === SyntaxKind.NumericLiteral) {
    return { type: "number", example: Number(expression.getText()) };
  }

  if (kind === SyntaxKind.TrueKeyword || kind === SyntaxKind.FalseKeyword) {
    return { type: "boolean", example: kind === SyntaxKind.TrueKeyword };
  }

  if (kind === SyntaxKind.NullKeyword) {
    return { nullable: true };
  }

  if (kind === SyntaxKind.ArrayLiteralExpression) {
    const elements = expression.getElements();
    return {
      type: "array",
      items: elements.length ? inferSchema(elements[0], depth + 1) : {},
    };
  }

  const resolved = resolveExpression(expression, depth + 1);

  if (
    resolved &&
    resolved !== expression &&
    resolved.getKind() === SyntaxKind.ObjectLiteralExpression
  ) {
    return inferSchema(resolved, depth + 1);
  }

  if (kind === SyntaxKind.ObjectLiteralExpression) {
    const properties = {};

    for (const property of expression.getProperties()) {
      if (property.getKind() === SyntaxKind.SpreadAssignment) {
        const spread = resolveExpression(property.getExpression(), depth + 1);

        if (spread?.getKind() === SyntaxKind.ObjectLiteralExpression) {
          Object.assign(properties, inferSchema(spread, depth + 1).properties);
        }

        continue;
      }

      if (property.getKind() !== SyntaxKind.PropertyAssignment) continue;

      const name = property.getName().replace(/^["']|["']$/g, "");
      const inferred = inferSchema(property.getInitializer(), depth + 1);

      const needsFallback =
        inferred.description ===
        "Inferred dynamically; validate against the running API.";

      properties[name] = needsFallback ? inferFieldSchema(name) : inferred;
    }

    return { type: "object", properties };
  }

  return {
    type: "object",
    description: "Inferred dynamically; validate against the running API.",
  };
}

function inferFieldSchema(name) {
  if (
    name.endsWith("_minor") ||
    name.endsWith("_count") ||
    [
      "amount",
      "page",
      "limit",
      "tier",
      "retry_count",
      "expires_in",
      "price_kes",
      "balance_coin",
      "rate",
      "spread_rate",
    ].includes(name)
  ) {
    return { type: "number", example: 1 };
  }

  if (
    [
      "success",
      "valid",
      "duplicate",
      "processed",
      "mock",
      "otp_required",
    ].includes(name)
  ) {
    return { type: "boolean", example: true };
  }

  if (
    name.includes("token") ||
    name.includes("reference") ||
    name.includes("code") ||
    name === "id" ||
    name.endsWith("_id") ||
    name.endsWith("_at") ||
    name.includes("phone") ||
    name.includes("email") ||
    name.includes("address") ||
    name.includes("name")
  ) {
    return { type: "string", example: "example_value" };
  }

  if (["coin", "from_coin", "to_coin"].includes(name)) {
    return {
      type: "string",
      enum: ["USDT", "USDC", "BTC", "ETH", "SOL"],
    };
  }

  if (name === "payment_type") {
    return {
      type: "string",
      enum: ["paybill", "till", "mpesa", "bank", "payflares_user"],
    };
  }

  if (name === "status") {
    return { type: "string", example: "success" };
  }

  if (name === "currency") {
    return { type: "string", example: "KES" };
  }

  if (
    [
      "password",
      "otp",
      "pin",
      "recipient",
      "account",
      "network",
      "language",
      "label",
      "subject",
      "topic",
      "decision",
      "type",
      "idempotency_key",
      "to_user",
    ].includes(name)
  ) {
    return { type: "string", example: "example_value" };
  }

  if (name === "wallets" || name === "data" || name === "referrals") {
    return {
      type: "array",
      items: { type: "object" },
    };
  }

  return {
    type: "object",
    description: "Structure requires further inference.",
  };
}

function collectRequestFields(handler, sourceName) {
  const fields = new Set();
  const requestExpression = `req.${sourceName}`;

  // Direct access: req.body.phone
  handler
    .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
    .forEach((node) => {
      const expression = node.getExpression();

      if (expression.getText() === requestExpression) {
        fields.add(node.getName());
      }
    });

  // Destructuring: const { phone, email } = req.body
  // Also handles: req.body || {}, req.body ?? {}
  handler
    .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
    .forEach((declaration) => {
      const initializer = declaration.getInitializer();

      if (!initializer) return;

      const containsRequest = initializer
        .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
        .some((node) => node.getText() === requestExpression);

      if (!containsRequest && initializer.getText() !== requestExpression) {
        return;
      }

      const nameNode = declaration.getNameNode();

      if (nameNode.getKind() === SyntaxKind.ObjectBindingPattern) {
        nameNode.getElements().forEach((element) => {
          const propertyName = element.getPropertyNameNode();

          fields.add(
            propertyName
              ? propertyName.getText().replace(/["']/g, "")
              : element.getName(),
          );
        });
      }
    });

  return [...fields].filter(Boolean);
}

function getSuccessStatus(jsonCall) {
  const expression = jsonCall.getExpression();

  if (expression.getKind() === SyntaxKind.PropertyAccessExpression) {
    const parent = expression.getExpression();

    if (parent.getKind() === SyntaxKind.CallExpression) {
      const statusCall = parent;
      if (statusCall.getExpression().getText().endsWith(".status")) {
        const value = statusCall.getArguments()[0]?.getText();
        if (value && /^\d+$/.test(value)) return value;
      }
    }
  }

  return "200";
}

function getResponseSchema(handler) {
  const responses = {};

  const jsonCalls = handler
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => {
      const expression = call.getExpression();
      return (
        expression.getKind() === SyntaxKind.PropertyAccessExpression &&
        expression.getName() === "json"
      );
    });

  for (const call of jsonCalls) {
    const argument = call.getArguments()[0];
    if (!argument) continue;
    // Do not document fail(...) responses as successful responses.
    if (
      argument.getKind() === SyntaxKind.CallExpression &&
      argument.getExpression().getText().includes("fail")
    ) {
      continue;
    }

    const status = getSuccessStatus(call);
    const schema = inferSchema(argument);

    responses[status] = {
      description:
        "Inferred successful response. Validate against runtime output.",
      content: {
        "application/json": {
          schema,
          example: exampleFor(schema),
        },
      },
    };
  }
  // Only use the default 200 when no explicit success status was discovered.
  if (!Object.keys(responses).length) {
    responses["200"] = {
      description: "Response shape requires manual review.",
    };
  }
  return responses;
}

function routeHandler(routeCall) {
  const args = routeCall.getArguments();

  for (let i = args.length - 1; i >= 1; i--) {
    const arg = args[i];

    if (
      arg.getKind() === SyntaxKind.ArrowFunction ||
      arg.getKind() === SyntaxKind.FunctionExpression
    ) {
      return arg;
    }
  }

  return undefined;
}

const OPTIONAL_BODY_ROUTES = new Set([
  "/v1/mock/instapay/complete/:paymentId",
  "/v1/profile",
  "/v1/support/tickets",
]);

const paths = {};

for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
  const expression = call.getExpression();

  if (expression.getKind() !== SyntaxKind.PropertyAccessExpression) continue;
  if (expression.getExpression().getText() !== "app") continue;

  const method = expression.getName().toLowerCase();
  if (!METHODS.has(method)) continue;

  const route = call.getArguments()[0];

  if (route?.getKind() !== SyntaxKind.StringLiteral) continue;

  const expressPath = route.getLiteralValue();
  const openApiPath = expressPath.replace(/:([a-zA-Z0-9_]+)/g, "{$1}");
  const handler = routeHandler(call);

  if (!handler) continue;

  const pathParameters = [...openApiPath.matchAll(/\{([^}]+)\}/g)].map(
    ([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    }),
  );

  const queryFields = collectRequestFields(handler, "query");
  const bodyFields = collectRequestFields(handler, "body");

  const parameters = [
    ...pathParameters,
    ...queryFields.map((name) => ({
      name,
      in: "query",
      required: false,
      schema: inferFieldSchema(name),
    })),
  ];

  const bodyProperties = Object.fromEntries(
    bodyFields.map((name) => [name, inferFieldSchema(name)]),
  );

  const handlerText = handler.getText();
  const protectedRoute = /\b(auth|admin)\b/.test(
    call
      .getArguments()
      .slice(1, -1)
      .map((arg) => arg.getText())
      .join(" "),
  );

  const responses = getResponseSchema(handler);

  if (!Object.keys(responses).length) {
    responses["200"] = {
      description: "Response shape requires manual review.",
    };
  }

  responses["400"] ||= {
    description: "Validation or business-rule error.",
  };

  if (protectedRoute) {
    responses["401"] ||= {
      description: "Authentication required or token invalid.",
    };
  }

  const operation = {
    operationId: `${method}_${expressPath
      .replace(/^\/+/, "")
      .replace(/[:/{}-]+/g, "_")
      .replace(/_+$/, "")}`,
    summary: `${method.toUpperCase()} ${expressPath}`,
    description:
      "Generated from src/server.ts. Review inferred contracts before production use.",
    tags: [expressPath.split("/").filter(Boolean)[1] || "Health"],
    ...(parameters.length ? { parameters } : {}),
    ...(protectedRoute ? { security: [{ bearerAuth: [] }] } : {}),
    ...(bodyFields.length
      ? {
          requestBody: {
            required: !OPTIONAL_BODY_ROUTES.has(expressPath),
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: bodyProperties,
                },
                example: exampleFor({
                  type: "object",
                  properties: bodyProperties,
                }),
              },
            },
          },
        }
      : {}),
    responses,
  };

  paths[openApiPath] ||= {};
  paths[openApiPath][method] = operation;
}

const spec = {
  openapi: "3.0.3",
  info: {
    title: "Payflares API",
    version: "1.0.0",
    description:
      "Generated from the Payflares Express mock API source. Mock integrations are simulated.",
  },
  servers: [
    {
      url: "http://localhost:4010",
      description: "Local mock server",
    },
    {
      url: "https://api.payflares.co.ke",
      description: "Planned production API",
    },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
      },
    },
  },
  paths,
};

fs.writeFileSync(
  path.resolve("openapi.generated.json"),
  JSON.stringify(spec, null, 2) + "\n",
);

console.log(`Generated OpenAPI for ${Object.keys(paths).length} routes.`);
console.log("Output: openapi.generated.json");
