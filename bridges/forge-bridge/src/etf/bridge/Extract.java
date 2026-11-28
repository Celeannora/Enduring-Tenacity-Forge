package etf.bridge;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream;

/**
 * Extract a .tar.bz2 archive. Used by the setup script because Windows'
 * built-in tar.exe often cannot decompress bzip2 on its own.
 *
 * Usage: java -cp commons-compress-1.24.0.jar;forge-bridge.jar etf.bridge.Extract archive.tar.bz2 destDir
 */
public final class Extract {
    private Extract() {}

    public static void main(String[] args) throws IOException {
        if (args.length != 2) {
            System.err.println("Usage: Extract <archive.tar.bz2> <destDir>");
            System.exit(2);
        }
        Path archive = Path.of(args[0]);
        Path dest = Path.of(args[1]).toAbsolutePath().normalize();
        Files.createDirectories(dest);
        long files = 0;
        try (InputStream raw = new BufferedInputStream(Files.newInputStream(archive), 1 << 20);
             BZip2CompressorInputStream bz = new BZip2CompressorInputStream(raw, true);
             TarArchiveInputStream tar = new TarArchiveInputStream(bz, "UTF-8")) {
            TarArchiveEntry entry;
            while ((entry = tar.getNextTarEntry()) != null) {
                Path target = dest.resolve(entry.getName()).normalize();
                if (!target.startsWith(dest)) {
                    throw new IOException("Archive entry escapes the destination: " + entry.getName());
                }
                if (entry.isDirectory()) {
                    Files.createDirectories(target);
                } else if (entry.isFile()) {
                    Files.createDirectories(target.getParent());
                    Files.copy(tar, target, StandardCopyOption.REPLACE_EXISTING);
                    if ((entry.getMode() & 0100) != 0) target.toFile().setExecutable(true);
                    if (++files % 2000 == 0) System.out.println("  extracted " + files + " files...");
                }
                // Links and special files are skipped on purpose.
            }
        }
        System.out.println("Extracted " + files + " files to " + dest);
    }
}
