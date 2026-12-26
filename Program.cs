using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using TradingJournal.Data;
using TradingJournal.Services;
using SeasonalityApp.Controllers;
using SeasonalityApp.Services;

var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.Logging.AddConsole();
if(args.Contains("--export-market-inbox",StringComparer.Ordinal)||args.Contains("--publish-market-inbox",StringComparer.Ordinal))
{
    if(!builder.Configuration.GetValue<bool>("MarketDailyInboxWorker:Enabled"))throw new InvalidOperationException("Explicit SQL worker opt-in required.");
    var sql=builder.Configuration.GetConnectionString("DefaultConnection")??throw new InvalidOperationException("SQL connection required.");
    var sqlBuilder=new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(sql);sqlBuilder.ConnectTimeout=Math.Max(sqlBuilder.ConnectTimeout,120);
    var store=new MarketDailySqlInbox(sqlBuilder.ConnectionString);
    var repository=Path.GetFullPath(builder.Configuration["MarketDailyInboxWorker:RepositoryRoot"]??throw new InvalidOperationException("Repository required."));
    var head=await store.ReadPublicationSnapshotAsync();
    if(args.Contains("--export-market-inbox",StringComparer.Ordinal))
    {
        var run=head is not null;
        var manifest=Path.Combine(repository,"data","generated","site","data","manifest.json");
        if(run&&File.Exists(manifest))
        {
            using var previous=System.Text.Json.JsonDocument.Parse(await File.ReadAllBytesAsync(manifest));
            if(previous.RootElement.TryGetProperty("marketDailySql",out var published))
            {
                var generation=published.GetProperty("generationId").GetInt64();
                if(generation>head!.GenerationId)throw new InvalidDataException("SQL head older than committed web generation.");
                if(generation==head!.GenerationId)
                {
                    if(published.GetProperty("stateSha256").GetString()!=head.StateSha256||published.GetProperty("receiptId").GetString()!=head.ReceiptId)
                        throw new InvalidDataException("Committed SQL generation identity changed.");
                    run=false;
                }
            }
        }
        if(run)MarketDailySqlPublication.Export(head!,repository,"artifacts/sql-market",DateTimeOffset.UtcNow);
        if(Environment.GetEnvironmentVariable("GITHUB_OUTPUT") is string output)await File.AppendAllTextAsync(output,"run="+run.ToString().ToLowerInvariant()+"\n");
        Console.WriteLine(System.Text.Json.JsonSerializer.Serialize(new {run,generationId=head?.GenerationId}));
    }
    else
    {
        if(!builder.Configuration.GetValue<bool>("MarketDailySqlPublication:Enabled"))throw new InvalidOperationException("Explicit SQL publication opt-in required.");
        if(head is null)throw new InvalidOperationException("No accepted SQL generation.");
        var context=Path.Combine(repository,"artifacts","sql-market","context.json");
        MarketDailySqlPublication.CheckContext(head,context);
        await store.WithPublicationFenceAsync(head,()=>MarketDailySqlPublication.CommitAsync(repository,context));
    }
    return;
}
// Explicit shadow-only CLI, before any stock/COT database registration or schema initialization.
// Requires a repository/Node runtime and an opt-in flag; never starts during ordinary web deployment.
if (args.Contains("--process-market-inbox-once", StringComparer.Ordinal)||args.Contains("--process-market-inbox-queue",StringComparer.Ordinal))
{
    if (!builder.Configuration.GetValue<bool>("MarketDailyInboxWorker:Enabled"))
        throw new InvalidOperationException("MarketDailyInboxWorker:Enabled must be explicitly true.");
    var inboxConnection=builder.Configuration.GetConnectionString("DefaultConnection");
    var repository=builder.Configuration["MarketDailyInboxWorker:RepositoryRoot"];
    var state=builder.Configuration["MarketDailyInboxWorker:BootstrapState"];
    if (string.IsNullOrWhiteSpace(inboxConnection)||string.IsNullOrWhiteSpace(repository)||string.IsNullOrWhiteSpace(state))
        throw new InvalidOperationException("Shadow inbox worker configuration incomplete.");
    var workerConnection=new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(inboxConnection);
    workerConnection.ConnectTimeout=Math.Max(workerConnection.ConnectTimeout,120);
    var worker=new MarketDailyInboxWorker(new MarketDailySqlInbox(workerConnection.ConnectionString),repository,state,
        builder.Configuration["MarketDailyInboxWorker:NodeExecutable"]??"node",
        builder.Configuration["MarketDailyInboxWorker:AnalyticsSnapshot"],builder.Configuration["MarketDailyInboxWorker:HtfFeed"]);
    var queue=args.Contains("--process-market-inbox-queue",StringComparer.Ordinal);
    for(var i=0;i<(queue?5:1);i++)
    {
        var result=await worker.ProcessOneAsync();
        Console.WriteLine(System.Text.Json.JsonSerializer.Serialize(result));
        if(result.Status=="Empty")break;
        if(result.Status!="Committed"){Environment.ExitCode=1;break;}
        if(queue&&i==4){Console.WriteLine("Queue batch limit reached; continue next scheduled run before publication.");Environment.ExitCode=1;}
    }
    return;
}
MarketDailyProbe.Register(builder.Services);
DataRunAudit.Register(builder.Services);
var marketMcpReady = MarketDailyMcp.Register(builder.Services, builder.Configuration);
// Explicit isolated probe host: no SQL registration, schema initialization or market jobs.
if (args.Contains("--market-daily-probe-only", StringComparer.OrdinalIgnoreCase))
{
    builder.Configuration["MarketDailyProbe:AllowLocalHttp"] = "true";
    var probe = builder.Build();
    probe.UseRouting();
    probe.UseCors();
    probe.UseRateLimiter();
    DataRunAudit.Map(probe);
    MarketDailyProbe.Map(probe);
    MarketDailyMcp.Map(probe, marketMcpReady);
    await probe.RunAsync();
    return;
}
var connection = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? throw new InvalidOperationException("ConnectionStrings:DefaultConnection is required.");
var refreshingCot = args.Contains("--refresh-cot-export", StringComparer.Ordinal);
var exporting = args.Contains("--export-static", StringComparer.OrdinalIgnoreCase) || refreshingCot;
// The daily and COT runs use SQLite files restored by Tools/databases.cjs.
static bool IsFile(string value) => value.StartsWith("Data Source=", StringComparison.OrdinalIgnoreCase) && value.EndsWith(".sqlite", StringComparison.OrdinalIgnoreCase);
if (exporting && !IsFile(connection))
{
    // A paused serverless SQL database can need more than 30 seconds to resume.
    var exportConnection = new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(connection) { ConnectTimeout = 120 };
    connection = exportConnection.ConnectionString;
}

if (IsFile(connection)) builder.Services.AddDbContext<SeasonalityDbContext>(options => options.UseSqlite(connection));
else builder.Services.AddDbContext<SeasonalityDbContext>(options => options.UseSqlServer(connection, sql =>
{
    sql.EnableRetryOnFailure(8, TimeSpan.FromSeconds(30), refreshingCot ? new[] { -2 } : null);
    if (exporting) sql.CommandTimeout(180);
}));
var cotConnection = builder.Configuration.GetConnectionString("CotConnection");
if (string.IsNullOrWhiteSpace(cotConnection))
{
    builder.Services.AddKeyedScoped<SeasonalityDbContext>("COT",
        (services, _) => services.GetRequiredService<SeasonalityDbContext>());
}
else
{
    if (exporting)
        cotConnection = new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(cotConnection) { ConnectTimeout = 120 }.ConnectionString;

    var cotOptions = new DbContextOptionsBuilder<SeasonalityDbContext>().UseSqlServer(cotConnection, sql =>
    {
        sql.EnableRetryOnFailure(8, TimeSpan.FromSeconds(30), refreshingCot ? new[] { -2 } : null);
        if (exporting) sql.CommandTimeout(180);
    }).Options;
    builder.Services.AddKeyedScoped<SeasonalityDbContext>("COT", (_, _) => new SeasonalityDbContext(cotOptions));
}
builder.Services.AddHttpClient();
builder.Services.AddHttpClient("CFTC", client =>
{
    client.Timeout = TimeSpan.FromSeconds(90);
    client.DefaultRequestHeaders.UserAgent.ParseAdd("SeasonalityApp-COT/1.0");
});
builder.Services.AddScoped<SeasonalityService>();
builder.Services.AddScoped<MarketPriceSources>();
builder.Services.AddScoped<CotService>();
builder.Services.AddScoped<StaticSiteExporter>();
builder.Services.AddSingleton<SeasonalityUpdateState>();
builder.Services.AddControllersWithViews().ConfigureApplicationPartManager(parts =>
{
    foreach (var part in parts.ApplicationParts.OfType<AssemblyPart>().Where(part => part.Assembly != typeof(SeasonalityController).Assembly).ToList())
        parts.ApplicationParts.Remove(part);
});

var app = builder.Build();
if (args.Contains("--refresh-cot-export", StringComparer.Ordinal))
{
    var index = Array.IndexOf(args, "--output");
    if (index < 0 || index + 1 >= args.Length) throw new ArgumentException("COT output required.");
    var output = Path.GetFullPath(args[index + 1]);
    if (!output.StartsWith(Path.GetFullPath("artifacts") + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || Directory.Exists(output) || File.Exists(output))
        throw new ArgumentException("COT export requires a new artifacts directory.");
    using var scope = app.Services.CreateScope();
    await scope.ServiceProvider.GetRequiredService<CotService>().UpdateAsync();
    await scope.ServiceProvider.GetRequiredService<StaticSiteExporter>().ExportCotAsync(output);
    return;
}
if (args.Contains("--export-data-run-audit", StringComparer.Ordinal))
{
    var index = Array.IndexOf(args, "--output");
    if(index<0||index+1>=args.Length)throw new ArgumentException("Audit output required.");
    var output=Path.GetFullPath(args[index+1]);
    if(!output.StartsWith(Path.GetFullPath("artifacts")+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||Path.GetExtension(output)!=".json")throw new ArgumentException("Audit output must be staged under artifacts.");
    var snapshot=await app.Services.GetRequiredService<DataRunAudit>().Read(CancellationToken.None);
    if(!snapshot.Ready)throw new InvalidOperationException("Cannot publish unavailable SQL audit.");
    Directory.CreateDirectory(Path.GetDirectoryName(output)!);
    await File.WriteAllTextAsync(output,System.Text.Json.JsonSerializer.Serialize(snapshot,new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web)));
    Console.WriteLine($"Published audit snapshot: {snapshot.Runs.Count} actual SQL receipts; no SQL writes.");
    return;
}
if (args.Contains("--render-static-shell", StringComparer.OrdinalIgnoreCase))
{
    var outputIndex = Array.IndexOf(args, "--output");
    if (outputIndex < 0 || outputIndex + 1 >= args.Length) throw new ArgumentException("Missing --output.");
    using var scope = app.Services.CreateScope();
    await scope.ServiceProvider.GetRequiredService<StaticSiteExporter>().RefreshShellAsync(args[outputIndex + 1]);
    return;
}
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<SeasonalityDbContext>();
    if (args.Contains("--export-static", StringComparer.OrdinalIgnoreCase))
    {
        var outputIndex = Array.IndexOf(args, "--output");
        if (outputIndex < 0 || outputIndex + 1 >= args.Length)
            throw new ArgumentException("--export-static requires --output <new-directory>.");
        // Export is deliberately read-only: no schema initialization or updates.
        await scope.ServiceProvider.GetRequiredService<StaticSiteExporter>().ExportAsync(args[outputIndex + 1]);
        return;
    }
    await db.Database.EnsureCreatedAsync();
    if (string.IsNullOrWhiteSpace(cotConnection) && !IsFile(connection)) await db.EnsureCotSchemaAsync();
    if (args.Contains("--update-missing-once", StringComparer.OrdinalIgnoreCase))
    {
        await scope.ServiceProvider.GetRequiredService<SeasonalityService>().UpdateMissingAsync();
        return;
    }
    if (args.Contains("--update-cot-once", StringComparer.OrdinalIgnoreCase))
    {
        await scope.ServiceProvider.GetRequiredService<CotService>().UpdateAsync();
        return;
    }
    if (args.Contains("--update-once", StringComparer.OrdinalIgnoreCase))
    {
        var stocks = scope.ServiceProvider.GetRequiredService<SeasonalityService>();
        await stocks.UpdateAsync();
        var stockReportIndex = Array.IndexOf(args, "--stock-refresh-report");
        if (stockReportIndex >= 0)
        {
            if (stockReportIndex + 1 >= args.Length) throw new ArgumentException("Stock refresh report path required");
            var reportPath = Path.GetFullPath(args[stockReportIndex + 1]);
            var auditRoot = Path.GetFullPath("artifacts") + Path.DirectorySeparatorChar;
            if (!reportPath.StartsWith(auditRoot, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Stock audit must be under artifacts/");
            Directory.CreateDirectory(Path.GetDirectoryName(reportPath)!);
            await File.WriteAllTextAsync(reportPath, System.Text.Json.JsonSerializer.Serialize(stocks.LastStockRefreshAudit));
        }
        return;
    }
}
if (!app.Environment.IsDevelopment()) app.UseExceptionHandler("/Home/Error");
app.UseStaticFiles();
app.UseRouting();
app.UseCors();
app.UseRateLimiter();
DataRunAudit.Map(app);
MarketDailyProbe.Map(app);
MarketDailyMcp.Map(app, marketMcpReady);
app.MapControllerRoute("default", "{controller=Seasonality}/{action=Index}/{id?}");
app.Run();
