export function aspnetFiles({ name, database }) {
  const sqlServer = database === 'sqlserver';
  return {
    'backend/global.json': JSON.stringify({ sdk: { version: '10.0.100', rollForward: 'latestFeature', allowPrerelease: false } }, null, 2) + '\n',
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
    <PackageReference Include="Microsoft.AspNetCore.OpenApi" Version="10.0.15" />${sqlServer ? '\n    <PackageReference Include="Microsoft.Data.SqlClient" Version="8.0.0" />' : ''}
  </ItemGroup>
</Project>
`,
    'backend/Api/Program.cs': `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddOpenApi();
var app = builder.Build();

app.MapOpenApi();
app.MapGet("/api/health", () => new { status = "ok", message = "Hello, ${name}! The frontend and backend are connected." });
${sqlServer ? 'app.MapGet("/api/db", ProjectDatabase.Check);\n' : ''}
app.Run();

public partial class Program { }
`,
    ...(sqlServer && { 'backend/Api/ProjectDatabase.cs': `using Microsoft.Data.SqlClient;

internal static class ProjectDatabase
{
    public static async Task<IResult> Check(CancellationToken cancellationToken)
    {
        var port = Environment.GetEnvironmentVariable("DB_PORT") ?? "1433";
        var password = Environment.GetEnvironmentVariable("DB_PASSWORD");
        if (string.IsNullOrEmpty(password) || !int.TryParse(port, out var number) || number is < 1024 or > 65535)
            return Results.Json(new { status = "unavailable" }, statusCode: 503);

        var settings = new SqlConnectionStringBuilder
        {
            DataSource = "tcp:127.0.0.1," + number,
            InitialCatalog = "app",
            UserID = "sa",
            Password = password,
            Encrypt = true,
            TrustServerCertificate = true,
            ConnectTimeout = 3
        };
        try
        {
            await using var connection = new SqlConnection(settings.ConnectionString);
            await connection.OpenAsync(cancellationToken);
            await using var command = new SqlCommand("SELECT 1", connection) { CommandTimeout = 3 };
            if (await command.ExecuteScalarAsync(cancellationToken) is 1)
                return Results.Ok(new { status = "ok", database = "sqlserver" });
        }
        catch (SqlException) { }
        return Results.Json(new { status = "unavailable" }, statusCode: 503);
    }
}
` }),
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
    'backend/Tests/HealthTests.cs': `using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

public class HealthTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly HttpClient client;

    public HealthTests(WebApplicationFactory<Program> factory) => client = factory.CreateClient();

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
