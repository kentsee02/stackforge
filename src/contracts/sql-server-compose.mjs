// @ts-check
export const sqlServerTerms =
  'https://www.microsoft.com/content/dam/microsoft/usetm/documents/sql-server/sql-server-2022-developer-express-evaluation/retail-packaged/SQLServer2022_SQLServer2022DeveloperExpressEvaluation_English.pdf';
export const sqlServerImage = 'mcr.microsoft.com/mssql/server:2022-latest';
export const sqlServerHealthcheck =
  'SQLCMDPASSWORD="$MSSQL_SA_PASSWORD" /opt/mssql-tools18/bin/sqlcmd -S 127.0.0.1 -U sa -C -b -l 3 -Q "SET NOCOUNT ON; SELECT 1"';
export const sqlServerQueryShell =
  'export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"; exec /opt/mssql-tools18/bin/sqlcmd -S tcp:127.0.0.1,1433 -d "$1" -U sa -C -b -l 4 -h -1 -W -x -X1';
