namespace Aar.Daemon.Tests;

public class PortTests
{
    [Theory]
    [InlineData(null, 5179)]
    [InlineData("5180", 5180)]
    [InlineData("65535", 65535)]
    public void UsesDefaultOrConfiguredPort(string? value, int expected)
    {
        Assert.Equal(expected, Program.ParsePort(value));
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("65536")]
    [InlineData("bad")]
    public void RejectsInvalidPort(string value)
    {
        Assert.Throws<InvalidOperationException>(() => Program.ParsePort(value));
    }
}
