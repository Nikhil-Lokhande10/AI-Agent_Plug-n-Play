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
  rlsEnabled: boolean;
  rlsForced: boolean;
}
export interface Catalog {
  columns: CatalogColumn[];
  tables: CatalogTable[];
}
