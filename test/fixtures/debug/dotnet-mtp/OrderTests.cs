using Xunit;

namespace Orders.Tests;

public class OrderTests
{
    [Fact]
    public void TotalAddsTheLines()
    {
        var lines = new[] { 3, 4 };
        var total = lines.Sum();
        Assert.Equal(7, total);
    }
}
