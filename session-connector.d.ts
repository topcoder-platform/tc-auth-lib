/** Creates a hidden Accounts frame and returns a reader for the renewed tcjwt cookie. */
declare function createAccountsConnector(url: string, frameId: string): () => Promise<string>;
export = createAccountsConnector;
