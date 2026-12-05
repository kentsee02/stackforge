export const sqliteJdbcVersion = '3.54.1.0';

export function springSqliteFiles(packageName) {
  const folder = packageName.replaceAll('.', '/');
  return {
    [`backend/src/main/java/${folder}/SqliteConfiguration.java`]: `package ${packageName};

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import javax.sql.DataSource;
import org.sqlite.SQLiteConfig;
import org.sqlite.SQLiteDataSource;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;

@Configuration(proxyBeanMethods = false)
class SqliteConfiguration {
    @Bean
    DataSource dataSource(@Value("\${spring.datasource.url}") String url) throws IOException {
        String prefix = "jdbc:sqlite:";
        if (!url.startsWith(prefix) || url.length() == prefix.length()) {
            throw new IllegalArgumentException("Configure a SQLite file in spring.datasource.url.");
        }
        Path file = Path.of(url.substring(prefix.length())).toAbsolutePath().normalize();
        Files.createDirectories(file.getParent());

        SQLiteConfig config = new SQLiteConfig();
        config.setBusyTimeout(3000);
        SQLiteDataSource source = new SQLiteDataSource(config);
        source.setUrl(prefix + file);
        new JdbcTemplate(source).execute("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
        return source;
    }
}
`,
    [`backend/src/test/java/${folder}/ApplicationTests.java`]: `package ${packageName};

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@SpringBootTest
class ApplicationTests {
    @TempDir
    static Path directory;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry properties) {
        properties.add("spring.datasource.url", () -> "jdbc:sqlite:" + directory.resolve("test.sqlite"));
    }

    @Autowired
    HealthController controller;

    @Test
    void initializesAndQueriesAnIsolatedDatabase() {
        assertEquals("ok", controller.health().get("status"));
        assertEquals(Map.of("status", "ok", "database", "sqlite"), controller.database().getBody());
        assertTrue(Files.isRegularFile(directory.resolve("test.sqlite")));
    }
}
`
  };
}
