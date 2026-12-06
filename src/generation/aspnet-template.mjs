const drivers = {
  sqlserver: {
    package: 'Microsoft.Data.SqlClient',
    version: '8.0.0',
    connection: 'SqlConnection',
    port: 1433,
    settings: `DataSource = "tcp:127.0.0.1," + number,
            InitialCatalog = "app",
            UserID = "sa",
            Password = password,
            Encrypt = true,
            TrustServerCertificate = true,
            ConnectTimeout = 3`
  },
  postgres: {
    package: 'Npgsql',
    version: '10.0.4',
    connection: 'NpgsqlConnection',
    port: 5432,
    settings: `Host = Environment.GetEnvironmentVariable("DB_HOST") ?? "127.0.0.1",
            Port = number,
            Database = Environment.GetEnvironmentVariable("DB_NAME") ?? "app",
            Username = Environment.GetEnvironmentVariable("DB_USER") ?? "app",
            Password = password,
            Timeout = 3`
  },
  mysql: {
    package: 'MySqlConnector',
    version: '2.6.2',
    connection: 'MySqlConnection',
    port: 3306,
    settings: `Server = Environment.GetEnvironmentVariable("DB_HOST") ?? "127.0.0.1",
            Port = (uint)number,
            Database = Environment.GetEnvironmentVariable("DB_NAME") ?? "app",
            UserID = Environment.GetEnvironmentVariable("DB_USER") ?? "app",
            Password = password,
            ConnectionTimeout = 3`
  },
  sqlite: { package: 'Microsoft.Data.Sqlite', version: '10.0.15' }
};

function serverDatabase(database, driver) {
  return `using System.Data.Common;
using ${driver.package};

internal static class ProjectDatabase
{
    public static async Task<IResult> Check(CancellationToken cancellationToken)
    {
        var port = Environment.GetEnvironmentVariable("DB_PORT") ?? "${driver.port}";
        var password = Environment.GetEnvironmentVariable("DB_PASSWORD");
        if (string.IsNullOrEmpty(password) || !int.TryParse(port, out var number) || number is < 1 or > 65535)
            return Results.Json(new { status = "unavailable" }, statusCode: 503);

        var settings = new ${driver.connection}StringBuilder
        {
            ${driver.settings}
        };
        try
        {
            await using var connection = new ${driver.connection}(settings.ConnectionString);
            await connection.OpenAsync(cancellationToken);
            await using var command = connection.CreateCommand();
            command.CommandText = "SELECT 1";
            command.CommandTimeout = 3;
            if (await command.ExecuteScalarAsync(cancellationToken) is not null)
                return Results.Ok(new { status = "ok", database = "${database}" });
        }
        catch (DbException) { }
        return Results.Json(new { status = "unavailable" }, statusCode: 503);
    }
}
`;
}

const sqliteDatabase = `using Microsoft.Data.Sqlite;

internal sealed class ProjectDatabase
{
    private readonly SqliteConnectionStringBuilder settings;

    public ProjectDatabase(string contentRoot, string connectionString)
    {
        settings = new SqliteConnectionStringBuilder(connectionString);
        settings.DataSource = Path.GetFullPath(settings.DataSource, contentRoot);
        settings.DefaultTimeout = 3;
        settings.Pooling = false;
    }

    public void Initialize()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(settings.DataSource)!);
        using var connection = new SqliteConnection(settings.ConnectionString);
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)";
        command.ExecuteNonQuery();
    }

    public IResult Check()
    {
        var readOnly = new SqliteConnectionStringBuilder(settings.ConnectionString) { Mode = SqliteOpenMode.ReadOnly };
        try
        {
            using var connection = new SqliteConnection(readOnly.ConnectionString);
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT COUNT(*) FROM notes";
            if (command.ExecuteScalar() is not null)
                return Results.Ok(new { status = "ok", database = "sqlite" });
        }
        catch (SqliteException) { }
        return Results.Json(new { status = "unavailable" }, statusCode: 503);
    }
}
`;

export function aspnetFiles({ name, database }) {
  const driver = drivers[database];
  const sqlite = database === 'sqlite';
  return {
    'backend/global.json':
      JSON.stringify(
        { sdk: { version: '10.0.100', rollForward: 'latestFeature', allowPrerelease: false } },
        null,
        2
      ) + '\n',
    'backend/StackForge.slnx': `<Solution>
  <Project Path="Api/Api.csproj" />
  <Project Path="Tests/Api.Tests.csproj" />
</Solution>
`,
    'backend/Api/Api.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.AspNetCore.OpenApi" Version="10.0.15" />${driver ? `\n    <PackageReference Include="${driver.package}" Version="${driver.version}" />` : ''}
  </ItemGroup>
</Project>
`,
    'backend/Api/Program.cs': `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddOpenApi();
var app = builder.Build();

app.MapOpenApi();
app.MapGet("/api/health", () => new { status = "ok", message = "Hello, ${name}! The frontend and backend are connected." });
${
  sqlite
    ? `var database = new ProjectDatabase(app.Environment.ContentRootPath, app.Configuration.GetConnectionString("App")!);
database.Initialize();
app.MapGet("/api/db", database.Check);
`
    : driver
      ? 'app.MapGet("/api/db", ProjectDatabase.Check);\n'
      : ''
}
app.Run();

public partial class Program { }
`,
    ...(driver && {
      'backend/Api/ProjectDatabase.cs': sqlite ? sqliteDatabase : serverDatabase(database, driver)
    }),
    ...(sqlite && {
      'backend/Api/appsettings.json':
        JSON.stringify({ ConnectionStrings: { App: 'Data Source=../data/app.sqlite' } }, null, 2) + '\n'
    }),
    'backend/Tests/Api.Tests.csproj': `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <IsPackable>false</IsPackable>
    <IsTestProject>true</IsTestProject>
    <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.AspNetCore.Mvc.Testing" Version="10.0.15" />
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="18.12.0" />
    <PackageReference Include="xunit" Version="2.9.3" />
    <PackageReference Include="xunit.runner.visualstudio" Version="4.0.2" PrivateAssets="all" />
    <ProjectReference Include="../Api/Api.csproj" />
  </ItemGroup>
</Project>
`,
    'backend/Tests/HealthTests.cs': `using System.Net.Http.Json;${sqlite ? '\nusing Microsoft.AspNetCore.Hosting;\nusing Microsoft.Data.Sqlite;\nusing Microsoft.Extensions.Configuration;' : ''}
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

public class HealthTests : IClassFixture<WebApplicationFactory<Program>>${sqlite ? ', IDisposable' : ''}
{
    private readonly HttpClient client;${
      sqlite
        ? `
    private readonly DirectoryInfo folder = Directory.CreateTempSubdirectory("stackforge-sqlite-test-");
    private readonly WebApplicationFactory<Program> sqliteFactory;

    public HealthTests(WebApplicationFactory<Program> factory)
    {
        var connection = new SqliteConnectionStringBuilder { DataSource = Path.Combine(folder.FullName, "test.sqlite") };
        sqliteFactory = factory.WithWebHostBuilder(host => host.ConfigureAppConfiguration((_, config) =>
            config.AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:App"] = connection.ConnectionString })));
        client = sqliteFactory.CreateClient();
    }

    [Fact]
    public async Task DatabaseHealthRespondsUsingAnIsolatedFile()
    {
        var result = await client.GetFromJsonAsync<DatabaseHealth>("/api/db");
        Assert.Equal(new DatabaseHealth("ok", "sqlite"), result);
        Assert.True(File.Exists(Path.Combine(folder.FullName, "test.sqlite")));
    }

    public void Dispose()
    {
        client.Dispose();
        sqliteFactory.Dispose();
        folder.Delete(recursive: true);
    }

    public record DatabaseHealth(string Status, string Database);`
        : `

    public HealthTests(WebApplicationFactory<Program> factory) => client = factory.CreateClient();`
    }

    [Fact]
    public async Task HealthAndOpenApiRespond()
    {
        var result = await client.GetFromJsonAsync<Health>("/api/health");
        Assert.NotNull(result);
        Assert.Equal("ok", result.Status);
        Assert.Contains("${name}", result.Message);
        var schema = await client.GetStringAsync("/openapi/v1.json");
        Assert.Contains("/api/health", schema);
    }

    public record Health(string Status, string Message);
}
`
  };
}
