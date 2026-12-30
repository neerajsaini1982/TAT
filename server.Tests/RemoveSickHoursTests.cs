using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Server.Controllers;
using Server.Data;
using Server.Models;
using Server.Security;

namespace Server.Tests;

// SickTimeEntriesController.Delete: taking back sick hours added by mistake.
public sealed class RemoveSickHoursTests : IDisposable
{
    private readonly SqliteConnection connection = new("Data Source=:memory:");
    private readonly AppDbContext db;
    private readonly Location location;
    private readonly Location otherLocation;
    private readonly Account admin;
    private readonly Account sam;

    public RemoveSickHoursTests()
    {
        connection.Open();
        db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite(connection).Options);
        db.Database.EnsureCreated();

        location = new Location { Name = "Test", LocationCode = "t1" };
        otherLocation = new Location { Name = "Other", LocationCode = "t2" };
        db.Locations.AddRange(location, otherLocation);
        db.SaveChanges();

        admin = Seed("admin", AccountRole.Admin, location);
        sam = Seed("sam", AccountRole.Employee, location);
    }

    public void Dispose()
    {
        db.Dispose();
        connection.Dispose();
    }

    private Account Seed(string username, AccountRole role, Location at)
    {
        var account = new Account { Username = username, FirstName = username, LastName = "Tester", Role = role, LocationId = at.Id };
        db.Accounts.Add(account);
        db.SaveChanges();
        return account;
    }

    private SickTimeEntry AddEntry(Account account)
    {
        var entry = new SickTimeEntry { AccountId = account.Id, Date = new DateOnly(2026, 9, 14), Minutes = 480, RecordedByAccountId = admin.Id };
        db.SickTimeEntries.Add(entry);
        db.SaveChanges();
        return entry;
    }

    private SickTimeEntriesController Controller() => new(db)
    {
        ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                [
                    new Claim(ClaimTypes.NameIdentifier, admin.Id.ToString()),
                    new Claim(ClaimTypes.Role, nameof(AccountRole.Admin)),
                    new Claim(TokenService.LocationCodeClaimType, location.LocationCode),
                ], "test")),
            },
        },
    };

    [Fact]
    public void Deletes_only_the_chosen_entry()
    {
        var mistake = AddEntry(sam);
        var kept = AddEntry(sam);

        Assert.IsType<NoContentResult>(Controller().Delete(mistake.Id));

        Assert.Equal(kept.Id, Assert.Single(db.SickTimeEntries).Id);
    }

    [Fact]
    public void An_admin_cannot_delete_another_locations_entry()
    {
        var entry = AddEntry(Seed("jo", AccountRole.Employee, otherLocation));

        Assert.IsType<NotFoundResult>(Controller().Delete(entry.Id));

        Assert.Single(db.SickTimeEntries);
    }
}
