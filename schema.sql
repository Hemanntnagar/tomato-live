CREATE TABLE IF NOT EXISTS actors(id text primary key,role text,capacity int,lat float8,lng float8,seen bigint);
CREATE INDEX IF NOT EXISTS rider_points ON actors USING gist(point(lng,lat)) WHERE role='rider' AND capacity>0;
CREATE TABLE IF NOT EXISTS orders(id text primary key,customer_id text,restaurant_id text,total float8,status text,paid int default 0,rider_id text,lat float8,lng float8,created bigint,changed bigint,ikey text,fingerprint text,unique(customer_id,ikey));
CREATE INDEX IF NOT EXISTS rider_load ON orders(rider_id,status);
CREATE TABLE IF NOT EXISTS events(id text primary key,order_id text unique);
CREATE TABLE IF NOT EXISTS jobs(order_id text primary key,due bigint);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS automatic int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS due ON jobs(due);
CREATE TABLE IF NOT EXISTS offers(offer_id text primary key,order_id text,rider_id text,expires bigint,state text);
CREATE UNIQUE INDEX IF NOT EXISTS exclusive_offer ON offers(order_id) WHERE state IN ('open','accepted');
CREATE INDEX IF NOT EXISTS pending ON offers(rider_id,state,expires);
CREATE INDEX IF NOT EXISTS history ON offers(order_id,rider_id,expires);

-- Serialize candidate reservation across serverless instances. The accept
-- transaction converts an open reservation into an active order atomically.
CREATE OR REPLACE FUNCTION dispatch_job(oid text) RETURNS int LANGUAGE plpgsql
-- This short indexed query runs on every queue callback. Keep per-call
-- memory bounded when a burst of orders enters READY simultaneously.
SET jit = off
SET work_mem = '1MB'
AS $$
DECLARE
 t bigint; job record; rider text; delay int;
BEGIN
 PERFORM 1 FROM orders WHERE id=oid FOR UPDATE;
 PERFORM pg_advisory_xact_lock(752901);
 t := floor(extract(epoch from clock_timestamp())*1000);
 SELECT j.due,j.automatic,k.lat,k.lng INTO job FROM jobs j JOIN orders o ON o.id=j.order_id
 JOIN actors k ON k.id=o.restaurant_id WHERE j.order_id=oid FOR UPDATE OF j;
 IF NOT FOUND THEN RETURN 0; END IF;
 IF job.due>t THEN RETURN ceil((job.due-t)/1000.0); END IF;
 UPDATE offers SET state='expired' WHERE order_id=oid AND state='open' AND expires<=t;
 SELECT a.id INTO rider FROM actors a
 CROSS JOIN LATERAL (SELECT sin(radians(a.lat-job.lat)/2)^2 +
 cos(radians(a.lat))*cos(radians(job.lat))*sin(radians(a.lng-job.lng)/2)^2 AS dist) d
 WHERE a.role='rider' AND a.capacity>0 AND a.seen>t-60000
 AND point(a.lng,a.lat) <@ box(point(job.lng-0.046/greatest(0.00001,cos(radians(abs(job.lat)+0.046))),job.lat-0.046),
 point(job.lng+0.046/greatest(0.00001,cos(radians(abs(job.lat)+0.046))),job.lat+0.046))
 AND d.dist<=sin(5.0/12742)^2
 AND a.capacity>(SELECT count(*) FROM orders WHERE rider_id=a.id AND status IN ('READY','PICKED_UP'))
 +(SELECT count(*) FROM offers WHERE rider_id=a.id AND state='open' AND expires>t)
 ORDER BY (SELECT max(expires) FROM offers WHERE order_id=oid AND rider_id=a.id) ASC NULLS FIRST,d.dist LIMIT 1;
 IF rider IS NOT NULL AND job.automatic=1 THEN
 UPDATE orders SET rider_id=rider,changed=t WHERE id=oid AND status='READY' AND rider_id IS NULL;
 DELETE FROM jobs WHERE order_id=oid;
 RETURN 0;
 END IF;
 IF rider IS NOT NULL THEN
 INSERT INTO offers VALUES(gen_random_uuid()::text,oid,rider,t+30000,'open');
 delay:=30;
 ELSE delay:=2;
 END IF;
 UPDATE jobs SET due=t+delay*1000 WHERE order_id=oid;
 RETURN delay;
END $$;
