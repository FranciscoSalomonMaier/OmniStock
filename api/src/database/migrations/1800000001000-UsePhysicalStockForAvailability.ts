import { MigrationInterface, QueryRunner } from 'typeorm';

export class UsePhysicalStockForAvailability1800000001000 implements MigrationInterface {
  name = 'UsePhysicalStockForAvailability1800000001000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM inventory_reservations WHERE status='ACTIVE')
        OR EXISTS (SELECT 1 FROM inventory_balances WHERE reserved_quantity<>0)
      THEN RAISE EXCEPTION 'Conclua as reservas ativas antes de usar o saldo físico como disponível';
      END IF;
    END $$`);
    await q.query(
      `ALTER TABLE inventory_balances ADD CONSTRAINT inventory_no_new_reservations CHECK (reserved_quantity=0)`,
    );
    await q.query(
      `ALTER TABLE inventory_reservations ADD CONSTRAINT reservation_no_new_active CHECK (status<>'ACTIVE')`,
    );
    await q.query(`CREATE OR REPLACE FUNCTION available_product_stock(c uuid,p uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
    WITH RECURSIVE expansion(id,qty,path) AS (SELECT p,1::numeric,ARRAY[p] UNION ALL
      SELECT child.component_product_id,e.qty*child.quantity,e.path||child.component_product_id FROM expansion e JOIN product_bundles b ON b.company_id=c AND b.bundle_product_id=e.id AND b.active JOIN product_bundle_components child ON child.bundle_id=b.id AND child.company_id=c AND child.active WHERE NOT child.component_product_id=ANY(e.path)),
    leaves AS (SELECT e.id,SUM(e.qty) qty FROM expansion e WHERE NOT EXISTS(SELECT 1 FROM product_bundles b WHERE b.company_id=c AND b.bundle_product_id=e.id AND b.active) GROUP BY e.id),
    limits AS (SELECT FLOOR(GREATEST(COALESCE(i.current_quantity,0),0)/l.qty) n FROM leaves l LEFT JOIN inventory_balances i ON i.company_id=c AND i.product_id=l.id)
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM product_bundles WHERE company_id=c AND bundle_product_id=p AND active) THEN COALESCE((SELECT current_quantity FROM inventory_balances WHERE company_id=c AND product_id=p),0)
      WHEN EXISTS(SELECT 1 FROM expansion e JOIN products pr ON pr.id=e.id AND pr.company_id=c WHERE pr.status<>'ACTIVE') OR EXISTS(SELECT 1 FROM expansion e JOIN product_bundles b ON b.company_id=c AND b.bundle_product_id=e.id AND b.active WHERE NOT EXISTS(SELECT 1 FROM product_bundle_components child WHERE child.company_id=c AND child.bundle_id=b.id AND child.active)) THEN 0
      ELSE COALESCE((SELECT MIN(n) FROM limits),0) END;
    $$`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE OR REPLACE FUNCTION available_product_stock(c uuid,p uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
    WITH RECURSIVE expansion(id,qty,path) AS (SELECT p,1::numeric,ARRAY[p] UNION ALL
      SELECT child.component_product_id,e.qty*child.quantity,e.path||child.component_product_id FROM expansion e JOIN product_bundles b ON b.company_id=c AND b.bundle_product_id=e.id AND b.active JOIN product_bundle_components child ON child.bundle_id=b.id AND child.company_id=c AND child.active WHERE NOT child.component_product_id=ANY(e.path)),
    leaves AS (SELECT e.id,SUM(e.qty) qty FROM expansion e WHERE NOT EXISTS(SELECT 1 FROM product_bundles b WHERE b.company_id=c AND b.bundle_product_id=e.id AND b.active) GROUP BY e.id),
    limits AS (SELECT FLOOR(GREATEST(COALESCE(i.current_quantity-i.reserved_quantity,0),0)/l.qty) n FROM leaves l LEFT JOIN inventory_balances i ON i.company_id=c AND i.product_id=l.id)
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM product_bundles WHERE company_id=c AND bundle_product_id=p AND active) THEN COALESCE((SELECT current_quantity-reserved_quantity FROM inventory_balances WHERE company_id=c AND product_id=p),0)
      WHEN EXISTS(SELECT 1 FROM expansion e JOIN products pr ON pr.id=e.id AND pr.company_id=c WHERE pr.status<>'ACTIVE') OR EXISTS(SELECT 1 FROM expansion e JOIN product_bundles b ON b.company_id=c AND b.bundle_product_id=e.id AND b.active WHERE NOT EXISTS(SELECT 1 FROM product_bundle_components child WHERE child.company_id=c AND child.bundle_id=b.id AND child.active)) THEN 0
      ELSE COALESCE((SELECT MIN(n) FROM limits),0) END;
    $$`);
    await q.query(
      'ALTER TABLE inventory_reservations DROP CONSTRAINT reservation_no_new_active',
    );
    await q.query(
      'ALTER TABLE inventory_balances DROP CONSTRAINT inventory_no_new_reservations',
    );
  }
}
