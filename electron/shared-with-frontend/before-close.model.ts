/** Document-local close request; never persisted or sent over sync. */
export interface BeforeCloseRequest {
  attemptId: string;
  ids: string[];
}
