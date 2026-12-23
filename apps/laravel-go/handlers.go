package main

import (
	"cmp"
	"encoding/json"
	"os"

	"go.laravel.com/db"
	"go.laravel.com/httpclient"
	"go.laravel.com/model"
	"go.laravel.com/web"
)

const perPage = 50

var slowServiceURL = cmp.Or(os.Getenv("SLOW_SERVICE_URL"), "http://slow-service:9100/")

type message struct {
	Message string `json:"message"`
}

func showMessage(_ *web.Request) *web.Response {
	return web.JSON(message{Message: "Hello, World!"})
}

func showSlow(r *web.Request) *web.Response {
	res, err := httpclient.Get(r, slowServiceURL)
	if err != nil {
		return web.Fail(err)
	}

	var body map[string]any
	if err := json.Unmarshal([]byte(res.Text()), &body); err != nil {
		return web.Fail(err)
	}

	return web.JSON(body)
}

func listChirps(r *web.Request) *web.Response {
	page, err := model.Query[Chirp]().With("author").Latest("id").Paginate(r, r.Page(perPage))
	if err != nil {
		return web.Fail(err)
	}

	return web.JSON(page)
}

func showChirp(r *web.Request) *web.Response {
	chirp, err := model.Query[Chirp]().With("author").FromRoute(r, "chirp")
	if err != nil {
		return web.Fail(err)
	}

	return web.JSON(chirp)
}

func listChirpRows(r *web.Request) *web.Response {
	rows, err := chirpRows().OrderByDesc("chirps.id").Limit(perPage).Get[ChirpRow](r)
	if err != nil {
		return web.Fail(err)
	}

	return web.JSON(rows)
}

func showChirpRow(r *web.Request) *web.Response {
	id, err := r.PathInt("chirp")
	if err != nil {
		return web.Fail(err)
	}

	row, err := chirpRows().WhereEq("chirps.id", id).First[ChirpRow](r)
	if err != nil {
		return web.Fail(err)
	}

	return web.JSON(row)
}

func chirpRows() *db.Query {
	return db.Table("chirps").
		Join("authors", "authors.id", "=", "chirps.author_id").
		Select("chirps.id", "chirps.text", "chirps.author_id", "authors.username")
}
