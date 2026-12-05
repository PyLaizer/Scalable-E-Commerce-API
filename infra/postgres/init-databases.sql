-- Initialize isolated databases for PostgreSQL microservices.
-- Executed once by the official Postgres image on fresh volume initialization.

CREATE DATABASE users_db;
CREATE DATABASE orders_db;
CREATE DATABASE payments_db;
