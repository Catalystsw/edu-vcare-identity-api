import "reflect-metadata";
import path from "path";
import {config} from "dotenv";

// Load test env BEFORE any module that reads process.env at import time.
// No infra mocks live here (§12) — integration tests use the real DB/Redis.
config({path: path.resolve(__dirname, "../.env.test")});
