/** What the data database looks like, as read by the broker from the live catalog. */
export interface CatalogColumn {
  schema: string;
  table: string;
  column: string;
  dataType: string; // information_schema data_type, e.g. 'uuid', 'text', 'numeric', 'timestamp with time zone'
}
export interface CatalogTable {
  schema: string;
  table: string;
  /** pg_class.relkind: r table, p partitioned, v view, m materialized view, f foreign table. */
  kind: string;
  rlsEnabled: boolean;
  rlsForced: boolean;
  /** Primary key and unique constraints, each as its column list. */
  uniqueKeys: string[][];
}
export interface Catalog {
  columns: CatalogColumn[];
  tables: CatalogTable[];
}
